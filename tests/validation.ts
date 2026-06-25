/**
 * Validation script for TCLA Phase 1.
 * Run with: npm run validate
 *
 * Tests (service-level, no HTTP server needed):
 *   1. Template rendering — happy path
 *   2. Template rendering — missing variable throws
 *   3. Duplicate draft prevention
 *   4. Terminal lead block
 *   5. Suppressed lead block
 *   6. Daily limit block
 *   7. Scheduler does not send the same draft twice
 */

process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'file:./dev.db';
process.env.EMAIL_FROM = 'test@tcla.dev';
process.env.NODE_ENV = 'test';

import { prisma } from '../src/db';
import { renderTemplate, TemplateRenderError, buildLeadVariables } from '../src/services/template.service';
import { createDraftForLeadStep, attachLeadsToCampaign } from '../src/services/draft.service';
import { runAllSafetyChecks } from '../src/services/safety.service';
import { sendDraft } from '../src/services/send.service';
import { runScheduledSends } from '../src/scheduler';
import {
  applyClassificationResult,
  computeInterestLevel,
  ClassificationResult,
} from '../src/services/classify.service';
import {
  getLeadTemperature,
  recalculateLeadScore,
} from '../src/services/scoring.service';

// ──────────────────────────────────────────────────────────────────────────────
// Simple test harness
// ──────────────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err instanceof Error ? err.message : String(err)}`);
    failed++;
  }
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

// ──────────────────────────────────────────────────────────────────────────────
// Test data helpers
// ──────────────────────────────────────────────────────────────────────────────

// Unique suffix per run to avoid collisions in a persistent DB
const RUN_ID = Date.now().toString(36);

async function createTestTemplate(overrides: Partial<{
  subject: string;
  body: string;
}> = {}) {
  return prisma.template.create({
    data: {
      name: `Test Template ${RUN_ID}`,
      subject: overrides.subject ?? 'Hello {first_name} from {company}',
      body: overrides.body ?? 'Hi {first_name},\n\nYour role at {company} is {role}.\n\nBest',
      variables: JSON.stringify(['first_name', 'company', 'role']),
    },
  });
}

async function createTestCampaign(overrides: Partial<{
  daily_limit: number;
  send_window_start: string;
  send_window_end: string;
  status: string;
}> = {}) {
  return prisma.campaign.create({
    data: {
      name: `Validation Campaign ${RUN_ID}`,
      status: overrides.status ?? 'active',
      daily_limit: overrides.daily_limit ?? 100,
      send_window_start: overrides.send_window_start ?? '00:00',
      send_window_end: overrides.send_window_end ?? '23:59',
      timezone: 'UTC',
    },
  });
}

async function createTestStep(campaignId: string, templateId: string, stepNumber = 1) {
  return prisma.campaignStep.create({
    data: { campaign_id: campaignId, template_id: templateId, step_number: stepNumber, delay_days: 0 },
  });
}

async function createTestLead(overrides: Partial<{
  status: string;
  email_suppressed: boolean;
  email_suppressed_reason: string;
  role: string | null;
}> = {}) {
  const email = `validation+${RUN_ID}+${Math.random().toString(36).slice(2)}@example.com`;
  return prisma.lead.create({
    data: {
      first_name: 'Alex',
      last_name: 'Test',
      email,
      company: 'Acme Inc',
      role: overrides.role !== undefined ? overrides.role : 'Engineer',
      status: overrides.status ?? 'New',
      email_suppressed: overrides.email_suppressed ?? false,
      email_suppressed_reason: overrides.email_suppressed_reason,
    },
  });
}

async function createApprovedDraft(leadId: string, campaignId: string, stepId: string) {
  const { draft } = await createDraftForLeadStep(leadId, campaignId, stepId);
  await prisma.draft.update({ where: { id: draft.id }, data: { status: 'approved' } });
  return prisma.draft.findUniqueOrThrow({ where: { id: draft.id } });
}

// ──────────────────────────────────────────────────────────────────────────────
// Tests
// ──────────────────────────────────────────────────────────────────────────────

async function runTests(): Promise<void> {
  console.log('\n═══ TCLA Phase 1 Validation ═══\n');

  // ── 1. Template rendering happy path ────────────────────────────────────────
  await test('Template rendering — replaces all variables', async () => {
    const { subject, body } = renderTemplate(
      'Hey {first_name} at {company}',
      'Your role is {role}. Email: {email}.',
      { first_name: 'Alice', company: 'Acme', role: 'CEO', email: 'a@acme.com' }
    );
    assert(subject === 'Hey Alice at Acme', `subject="${subject}"`);
    assert(body === 'Your role is CEO. Email: a@acme.com.', `body="${body}"`);
  });

  // ── 2. Template rendering — missing variable ─────────────────────────────────
  await test('Template rendering — throws on missing variable', async () => {
    let caught = false;
    try {
      renderTemplate('Hello {first_name}', 'From {company} — {role}', {
        first_name: 'Bob',
        company: 'Beta',
        // role is missing
      });
    } catch (err) {
      assert(err instanceof TemplateRenderError, 'Expected TemplateRenderError');
      const tErr = err as TemplateRenderError;
      assert(
        tErr.unresolvedVariables.includes('role'),
        `Unresolved should include 'role', got: ${JSON.stringify(tErr.unresolvedVariables)}`
      );
      caught = true;
    }
    assert(caught, 'Expected error to be thrown');
  });

  // ── 3. Duplicate draft prevention ───────────────────────────────────────────
  await test('Duplicate draft prevention — returns existing draft', async () => {
    const template = await createTestTemplate();
    const campaign = await createTestCampaign();
    const step = await createTestStep(campaign.id, template.id);
    const lead = await createTestLead();

    const first = await createDraftForLeadStep(lead.id, campaign.id, step.id);
    const second = await createDraftForLeadStep(lead.id, campaign.id, step.id);

    assert(first.created === true, 'First call should create');
    assert(second.created === false, 'Second call should NOT create');
    assert(first.draft.id === second.draft.id, 'Same draft id should be returned');

    const count = await prisma.draft.count({
      where: { lead_id: lead.id, campaign_id: campaign.id, campaign_step_id: step.id },
    });
    assert(count === 1, `Expected 1 draft, found ${count}`);
  });

  // ── 4. Terminal lead is blocked ──────────────────────────────────────────────
  await test('Terminal lead block — safety check fails', async () => {
    const template = await createTestTemplate();
    const campaign = await createTestCampaign();
    const step = await createTestStep(campaign.id, template.id);
    const lead = await createTestLead({ status: 'Do Not Contact' });

    const { draft } = await createDraftForLeadStep(lead.id, campaign.id, step.id);
    await prisma.draft.update({ where: { id: draft.id }, data: { status: 'approved' } });

    const check = await runAllSafetyChecks(
      { id: draft.id, lead_id: lead.id, campaign_id: campaign.id, status: 'approved' },
      false
    );

    assert(!check.ok, 'Safety check should fail for terminal lead');
    assert(
      check.reason?.includes('terminal') ?? false,
      `Expected "terminal" in reason, got: "${check.reason}"`
    );
  });

  // ── 5. Suppressed lead is blocked ───────────────────────────────────────────
  await test('Suppressed lead block — safety check fails', async () => {
    const template = await createTestTemplate();
    const campaign = await createTestCampaign();
    const step = await createTestStep(campaign.id, template.id);
    const lead = await createTestLead({
      email_suppressed: true,
      email_suppressed_reason: 'Bounce detected',
    });

    const { draft } = await createDraftForLeadStep(lead.id, campaign.id, step.id);
    await prisma.draft.update({ where: { id: draft.id }, data: { status: 'approved' } });

    const check = await runAllSafetyChecks(
      { id: draft.id, lead_id: lead.id, campaign_id: campaign.id, status: 'approved' },
      false
    );

    assert(!check.ok, 'Safety check should fail for suppressed lead');
    assert(
      check.reason?.includes('suppressed') ?? false,
      `Expected "suppressed" in reason, got: "${check.reason}"`
    );
  });

  // ── 6. Daily limit block ─────────────────────────────────────────────────────
  await test('Daily limit block — safety check fails when limit reached', async () => {
    const template = await createTestTemplate();
    // Campaign with limit of 1
    const campaign = await createTestCampaign({ daily_limit: 1 });
    const step = await createTestStep(campaign.id, template.id);

    // Seed one sent event to consume the limit
    const existingLead = await createTestLead();
    await prisma.emailEvent.create({
      data: {
        lead_id: existingLead.id,
        campaign_id: campaign.id,
        event_type: 'sent',
      },
    });

    // Now try to send another
    const newLead = await createTestLead();
    const { draft } = await createDraftForLeadStep(newLead.id, campaign.id, step.id);
    await prisma.draft.update({ where: { id: draft.id }, data: { status: 'approved' } });

    const check = await runAllSafetyChecks(
      { id: draft.id, lead_id: newLead.id, campaign_id: campaign.id, status: 'approved' },
      false
    );

    assert(!check.ok, 'Safety check should fail when daily limit is reached');
    assert(
      check.reason?.includes('Daily limit') ?? false,
      `Expected "Daily limit" in reason, got: "${check.reason}"`
    );
  });

  // ── 7. Scheduler does not send same draft twice ──────────────────────────────
  await test('Scheduler idempotency — same draft not sent twice', async () => {
    const template = await createTestTemplate({ body: 'Hi {first_name}, from {company} re {role}' });
    const campaign = await createTestCampaign({ daily_limit: 100 });
    const step = await createTestStep(campaign.id, template.id);
    const lead = await createTestLead();

    // Create and approve a draft with no scheduled_at (due immediately)
    const draft = await createApprovedDraft(lead.id, campaign.id, step.id);
    assert(draft.status === 'approved', 'Draft should be approved');

    // First scheduler run — should send it
    const run1 = await runScheduledSends();
    assert(run1.sent >= 1, `Expected at least 1 sent, got ${run1.sent}`);

    // Verify draft is now in 'sent' state
    const afterFirst = await prisma.draft.findUniqueOrThrow({ where: { id: draft.id } });
    assert(afterFirst.status === 'sent', `Expected "sent", got "${afterFirst.status}"`);

    // Second scheduler run — should NOT send it again
    const run2 = await runScheduledSends();
    const sentCount = await prisma.emailEvent.count({
      where: { draft_id: draft.id, event_type: 'sent' },
    });
    assert(sentCount === 1, `Expected exactly 1 sent event, found ${sentCount}`);
    assert(
      run2.sent === 0 || !(await prisma.draft.findFirst({
        where: { id: draft.id, status: 'sent' },
        select: { id: true }
      })) === false,
      'Second run should not re-send the draft'
    );

    // More direct check: draft must still be 'sent' (not re-processed)
    const afterSecond = await prisma.draft.findUniqueOrThrow({ where: { id: draft.id } });
    assert(afterSecond.status === 'sent', `Draft status should still be "sent", got "${afterSecond.status}"`);
    assert(sentCount === 1, 'Exactly one sent event should exist');
  });

  // ── 8. Missing-variable draft is blocked at approval ────────────────────────
  await test('Draft with unresolved variable — blocked at approval', async () => {
    // Template uses {role} but we create a lead without a role
    const template = await createTestTemplate({
      subject: 'Hello {first_name}',
      body: 'Your role is {role} at {company}.',
    });
    const campaign = await createTestCampaign();
    const step = await createTestStep(campaign.id, template.id);
    const lead = await createTestLead({ role: null }); // no role

    // Draft creation should throw because {role} can't be resolved
    let caught = false;
    try {
      await createDraftForLeadStep(lead.id, campaign.id, step.id);
    } catch (err) {
      assert(err instanceof TemplateRenderError, `Expected TemplateRenderError, got ${err}`);
      caught = true;
    }
    assert(caught, 'Should have thrown TemplateRenderError for missing {role}');
  });

  // ── 9. Draft in `sending` state is blocked by safety check ──────────────────
  await test('Sending status block — safety check returns clear error', async () => {
    const template = await createTestTemplate();
    const campaign = await createTestCampaign();
    const step = await createTestStep(campaign.id, template.id);
    const lead = await createTestLead();

    const { draft } = await createDraftForLeadStep(lead.id, campaign.id, step.id);

    const check = await runAllSafetyChecks(
      { id: draft.id, lead_id: lead.id, campaign_id: campaign.id, status: 'sending' },
      false
    );

    assert(!check.ok, 'Safety check should fail for sending status');
    assert(
      check.reason === 'Draft is already being processed',
      `Expected exact message, got: "${check.reason}"`
    );
  });

  // ── 10. Concurrent manual sends — provider called only once ─────────────────
  await test('Concurrent send — provider called once, second request rejected', async () => {
    const template = await createTestTemplate();
    const campaign = await createTestCampaign({ daily_limit: 100 });
    const step = await createTestStep(campaign.id, template.id);
    const lead = await createTestLead();

    const draft = await createApprovedDraft(lead.id, campaign.id, step.id);

    // Fire two sendDraft calls simultaneously.
    // The atomic claim (approved → sending) ensures only one can proceed to
    // the email provider; the second will receive count=0 and throw.
    const results = await Promise.allSettled([
      sendDraft(draft.id, false),
      sendDraft(draft.id, false),
    ]);

    const successes = results.filter((r) => r.status === 'fulfilled').length;
    const failures  = results.filter((r) => r.status === 'rejected').length;

    assert(successes === 1, `Expected exactly 1 success, got ${successes}`);
    assert(failures  === 1, `Expected exactly 1 failure, got ${failures}`);

    const rejection = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert(
      (rejection.reason as Error).message.includes('already being processed') ||
      (rejection.reason as Error).message.includes('not eligible'),
      `Rejection message was: "${(rejection.reason as Error).message}"`
    );

    // Exactly one sent event must exist — provider was called once
    const sentEvents = await prisma.emailEvent.count({
      where: { draft_id: draft.id, event_type: 'sent' },
    });
    assert(sentEvents === 1, `Expected 1 sent event, found ${sentEvents}`);

    const finalDraft = await prisma.draft.findUniqueOrThrow({ where: { id: draft.id } });
    assert(finalDraft.status === 'sent', `Expected "sent", got "${finalDraft.status}"`);
  });

  // ── Phase 3: AI Classification (service-level, no OpenAI call) ─────────────
  console.log('\n═══ TCLA Phase 3 Validation ═══\n');

  // Helper: create a minimal reply EmailEvent for a lead
  async function createReplyEvent(leadId: string) {
    return prisma.emailEvent.create({
      data: {
        lead_id: leadId,
        event_type: 'reply',
        subject: 'Re: Quick question',
        body_text: 'Hi, I am interested in learning more.',
      },
    });
  }

  function mockResult(
    classification: ClassificationResult['classification'],
    confidence: number
  ): ClassificationResult {
    return {
      classification,
      confidence,
      reason: 'test',
      recommended_status: '',
      requires_human_review: false,
    };
  }

  // ── P3-1. interested → Interested ────────────────────────────────────────
  await test('interested (high confidence) → lead status = Interested', async () => {
    const lead = await createTestLead({ status: 'New' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('interested', 0.95));
    assert(result.classificationStatus === 'classified', 'should be classified');
    assert(result.leadStatusChanged === true, 'should change status');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'Interested', `expected Interested, got "${updated.status}"`);
  });

  // ── P3-2. clarifying → Clarifying ────────────────────────────────────────
  await test('clarifying (high confidence) → lead status = Clarifying', async () => {
    const lead = await createTestLead({ status: 'New' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('clarifying', 0.90));
    assert(result.classificationStatus === 'classified', 'should be classified');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'Clarifying', `expected Clarifying, got "${updated.status}"`);
  });

  // ── P3-3. not_interested → Not Interested (needs >= 0.95 as high-risk) ──────
  await test('not_interested (confidence >= 0.95) → lead status = Not Interested', async () => {
    const lead = await createTestLead({ status: 'In Sequence' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('not_interested', 0.96));
    assert(result.classificationStatus === 'classified', 'should be classified');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'Not Interested', `expected "Not Interested", got "${updated.status}"`);
  });

  // ── P3-4. soft_opportunity → Soft Opportunity ─────────────────────────────
  await test('soft_opportunity (high confidence) → lead status = Soft Opportunity', async () => {
    const lead = await createTestLead({ status: 'New' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('soft_opportunity', 0.88));
    assert(result.classificationStatus === 'classified', 'should be classified');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'Soft Opportunity', `expected "Soft Opportunity", got "${updated.status}"`);
  });

  // ── P3-5. meeting_intent → Meeting Scheduling ──────────────────────────────
  await test('meeting_intent (high confidence) → lead status = Meeting Scheduling', async () => {
    const lead = await createTestLead({ status: 'Interested' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('meeting_intent', 0.93));
    assert(result.classificationStatus === 'classified', 'should be classified');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'Meeting Scheduling', `expected "Meeting Scheduling", got "${updated.status}"`);
  });

  // ── P3-6. unsubscribe → Do Not Contact ────────────────────────────────────
  await test('unsubscribe (high confidence) → lead status = Do Not Contact', async () => {
    const lead = await createTestLead({ status: 'In Sequence' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('unsubscribe', 0.97));
    assert(result.classificationStatus === 'classified', 'should be classified');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'Do Not Contact', `expected "Do Not Contact", got "${updated.status}"`);
  });

  // ── P3-7. bounce → lead suppressed ────────────────────────────────────────
  await test('bounce (high confidence) → lead suppressed + status = Bounce', async () => {
    const lead = await createTestLead({ status: 'In Sequence' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('bounce', 0.99));
    assert(result.classificationStatus === 'classified', 'should be classified');
    assert(result.leadSuppressed === true, 'lead should be suppressed');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'Bounce', `expected Bounce, got "${updated.status}"`);
    assert(updated.email_suppressed === true, 'email_suppressed should be true');
    assert(updated.email_suppressed_reason === 'bounce', `reason="${updated.email_suppressed_reason}"`);
  });

  // ── P3-8. low confidence → needs_review, no status change ─────────────────
  await test('low confidence (<0.85) → needs_review, lead status unchanged', async () => {
    const lead = await createTestLead({ status: 'New' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('interested', 0.60));
    assert(result.classificationStatus === 'needs_review', `expected needs_review, got "${result.classificationStatus}"`);
    assert(result.leadStatusChanged === false, 'status should not change at low confidence');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'New', `lead status should be unchanged (New), got "${updated.status}"`);
  });

  // ── P3-9. terminal lead → needs_review, status not changed ────────────────
  await test('terminal lead → classify as needs_review, status not auto-changed', async () => {
    const lead = await createTestLead({ status: 'Meeting Scheduled' });
    const event = await createReplyEvent(lead.id);
    // High confidence interested reply — but lead is terminal
    const result = await applyClassificationResult(event, mockResult('interested', 0.95));
    assert(result.classificationStatus === 'needs_review', `expected needs_review, got "${result.classificationStatus}"`);
    assert(result.leadStatusChanged === false, 'terminal lead status must not auto-change');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(
      updated.status === 'Meeting Scheduled',
      `lead status should still be "Meeting Scheduled", got "${updated.status}"`
    );
  });

  // ── P3-10. unknown → always needs_review, no status change ─────────────────
  await test('unknown (any confidence) → needs_review, lead status unchanged', async () => {
    const lead = await createTestLead({ status: 'New' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('unknown', 0.99));
    assert(result.classificationStatus === 'needs_review', `expected needs_review, got "${result.classificationStatus}"`);
    assert(result.leadStatusChanged === false, 'unknown must never auto-change status');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'New', `lead status should be unchanged, got "${updated.status}"`);
  });

  // ── P3-11. not_interested below 0.95 → needs_review (high-risk rule) ───────
  await test('not_interested (confidence 0.88) → needs_review (blocked by high-risk rule)', async () => {
    const lead = await createTestLead({ status: 'In Sequence' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('not_interested', 0.88));
    assert(result.classificationStatus === 'needs_review', `expected needs_review, got "${result.classificationStatus}"`);
    assert(result.leadStatusChanged === false, 'should not change status below 0.95');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'In Sequence', `status should be unchanged, got "${updated.status}"`);
  });

  // ── P3-12. unsubscribe below 0.95 → needs_review (high-risk rule) ──────────
  await test('unsubscribe (confidence 0.80) → needs_review (blocked by high-risk rule)', async () => {
    const lead = await createTestLead({ status: 'In Sequence' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('unsubscribe', 0.80));
    assert(result.classificationStatus === 'needs_review', `expected needs_review, got "${result.classificationStatus}"`);
    assert(result.leadStatusChanged === false, 'should not apply DNC below 0.95');
    const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert(updated.status === 'In Sequence', `status should be unchanged, got "${updated.status}"`);
  });

  // ── P3-13. rfp_requested below 0.95 → needs_review (high-risk rule) ────────
  await test('rfp_requested (confidence 0.90) → needs_review (blocked by high-risk rule)', async () => {
    const lead = await createTestLead({ status: 'Interested' });
    const event = await createReplyEvent(lead.id);
    const result = await applyClassificationResult(event, mockResult('rfp_requested', 0.90));
    assert(result.classificationStatus === 'needs_review', `expected needs_review, got "${result.classificationStatus}"`);
    assert(result.leadStatusChanged === false, 'should not apply RFP status below 0.95');
  });

  // ── P3-14. computeInterestLevel — pure function, no DB ─────────────────────
  await test('computeInterestLevel — meeting_intent → high', async () => {
    assert(computeInterestLevel('meeting_intent', 'any body') === 'high', 'meeting_intent should be high');
  });

  await test('computeInterestLevel — interested + explicit keyword → high', async () => {
    assert(
      computeInterestLevel('interested', 'Can we schedule a demo call next week?') === 'high',
      'interested with schedule keyword should be high'
    );
  });

  await test('computeInterestLevel — interested + vague reply → medium', async () => {
    assert(
      computeInterestLevel('interested', 'Sounds good, keep me in the loop.') === 'medium',
      'vague interested reply should be medium'
    );
  });

  await test('computeInterestLevel — clarifying with 2+ questions → medium', async () => {
    assert(
      computeInterestLevel('clarifying', 'What is your pricing? And how long does setup take?') === 'medium',
      'clarifying with 2 questions should be medium'
    );
  });

  await test('computeInterestLevel — clarifying with 1 question → low', async () => {
    assert(
      computeInterestLevel('clarifying', 'What does this cost?') === 'low',
      'clarifying with 1 question should be low'
    );
  });

  await test('computeInterestLevel — not_interested → null', async () => {
    assert(
      computeInterestLevel('not_interested', 'Not for us, thanks.') === null,
      'not_interested should return null'
    );
  });

  // ── Phase 6: Lead Scoring Engine ────────────────────────────────────────────
  console.log('\n═══ TCLA Phase 6 Validation ═══\n');

  // Helper: create a reply EmailEvent with an optional AI classification already set
  async function createClassifiedReplyEvent(
    leadId: string,
    classification: string | null = null,
    createdAt?: Date
  ) {
    return prisma.emailEvent.create({
      data: {
        lead_id: leadId,
        event_type: 'reply',
        subject: 'Re: Test',
        body_text: 'Test reply body',
        ai_classification: classification,
        classification_status: classification ? 'classified' : null,
        ...(createdAt ? { created_at: createdAt } : {}),
      },
    });
  }

  // Helper: create a sent EmailEvent (outbound)
  async function createSentEvent(leadId: string, campaignId: string, createdAt?: Date) {
    return prisma.emailEvent.create({
      data: {
        lead_id: leadId,
        campaign_id: campaignId,
        event_type: 'sent',
        ...(createdAt ? { created_at: createdAt } : {}),
      },
    });
  }

  // ── P6-1. getLeadTemperature — threshold mapping (pure function) ─────────
  await test('getLeadTemperature — score 0 → cold', async () => {
    assert(getLeadTemperature(0) === 'cold', 'score 0 should be cold');
  });

  await test('getLeadTemperature — score 30 → cold', async () => {
    assert(getLeadTemperature(30) === 'cold', 'score 30 should be cold');
  });

  await test('getLeadTemperature — score 31 → warm', async () => {
    assert(getLeadTemperature(31) === 'warm', 'score 31 should be warm');
  });

  await test('getLeadTemperature — score 70 → warm', async () => {
    assert(getLeadTemperature(70) === 'warm', 'score 70 should be warm');
  });

  await test('getLeadTemperature — score 71 → hot', async () => {
    assert(getLeadTemperature(71) === 'hot', 'score 71 should be hot');
  });

  await test('getLeadTemperature — score 100 → hot', async () => {
    assert(getLeadTemperature(100) === 'hot', 'score 100 should be hot');
  });

  // ── P6-2. interested classification increases score ───────────────────────
  await test('interested classification — score increases above zero', async () => {
    const lead = await createTestLead();
    await createClassifiedReplyEvent(lead.id, 'interested');

    const result = await recalculateLeadScore(lead.id);

    // +20 (reply) + +30 (interested) = 50
    assert(result.newScore === 50, `expected 50, got ${result.newScore}`);
    assert(result.newScore > result.previousScore, 'score should increase');
    assert(result.newTemperature === 'warm', `expected warm, got ${result.newTemperature}`);
  });

  // ── P6-3. meeting_intent makes lead hot ──────────────────────────────────
  // Two replies: one plain (+20), one meeting_intent (+20+40), plus multiple-reply bonus (+10) = 90 → hot
  await test('meeting_intent — lead becomes hot after two replies', async () => {
    const lead = await createTestLead();
    await createClassifiedReplyEvent(lead.id, null);              // plain reply +20
    await createClassifiedReplyEvent(lead.id, 'meeting_intent');  // +20 +40

    const result = await recalculateLeadScore(lead.id);

    // 20 + 20 + 40 + 10 (multiple) = 90
    assert(result.newScore === 90, `expected 90, got ${result.newScore}`);
    assert(result.newTemperature === 'hot', `expected hot, got ${result.newTemperature}`);
  });

  // ── P6-4. unsubscribe clamps score to 0 and cold ─────────────────────────
  await test('unsubscribe — score clamped to 0, temperature = cold', async () => {
    const lead = await createTestLead();
    await createClassifiedReplyEvent(lead.id, 'unsubscribe');

    const result = await recalculateLeadScore(lead.id);

    // raw = +20 (reply) + -100 (unsubscribe) = -80 → clamped to 0
    assert(result.newScore === 0, `expected 0, got ${result.newScore}`);
    assert(result.newTemperature === 'cold', `expected cold, got ${result.newTemperature}`);
  });

  // ── P6-5. bounce clamps score to 0 and cold ──────────────────────────────
  await test('bounce — score clamped to 0, temperature = cold', async () => {
    const lead = await createTestLead();
    await createClassifiedReplyEvent(lead.id, 'bounce');

    const result = await recalculateLeadScore(lead.id);

    // raw = +20 (reply) + -100 (bounce) = -80 → clamped to 0
    assert(result.newScore === 0, `expected 0, got ${result.newScore}`);
    assert(result.newTemperature === 'cold', `expected cold, got ${result.newTemperature}`);
  });

  // ── P6-6. score never exceeds 100 ────────────────────────────────────────
  await test('score never exceeds 100 — many positive events clamped', async () => {
    const lead = await createTestLead();
    // 5 rfp_requested replies: 5×(20+50) = 350 + multiple bonus 10 → raw 360 → clamped 100
    for (let i = 0; i < 5; i++) {
      await createClassifiedReplyEvent(lead.id, 'rfp_requested');
    }

    const result = await recalculateLeadScore(lead.id);

    assert(result.newScore <= 100, `score ${result.newScore} exceeds maximum 100`);
    assert(result.newScore === 100, `expected exactly 100 (clamped), got ${result.newScore}`);
  });

  // ── P6-7. score never drops below 0 ──────────────────────────────────────
  await test('score never drops below 0 — large negative events clamped', async () => {
    const lead = await createTestLead();
    // 3 not_interested replies: 3×(20-50)=-90 + multiple bonus 10 → raw -80 → clamped 0
    for (let i = 0; i < 3; i++) {
      await createClassifiedReplyEvent(lead.id, 'not_interested');
    }

    const result = await recalculateLeadScore(lead.id);

    assert(result.newScore >= 0, `score ${result.newScore} is below minimum 0`);
    assert(result.newScore === 0, `expected exactly 0 (clamped), got ${result.newScore}`);
  });

  // ── P6-8. recalculation is idempotent ────────────────────────────────────
  await test('recalculation is idempotent — same score on second call', async () => {
    const lead = await createTestLead();
    await createClassifiedReplyEvent(lead.id, 'interested');
    await createClassifiedReplyEvent(lead.id, 'clarifying');

    const first  = await recalculateLeadScore(lead.id);
    const second = await recalculateLeadScore(lead.id);

    assert(
      first.newScore === second.newScore,
      `scores differ: first=${first.newScore}, second=${second.newScore}`
    );
    assert(
      first.newTemperature === second.newTemperature,
      `temperatures differ: ${first.newTemperature} vs ${second.newTemperature}`
    );

    // LeadScoreEvent rows should not accumulate
    const scoreEventCount = await prisma.leadScoreEvent.count({ where: { lead_id: lead.id } });
    const breakdownLen = first.breakdown.length;
    assert(
      scoreEventCount === breakdownLen,
      `expected ${breakdownLen} score events, found ${scoreEventCount} (idempotency violation)`
    );
  });

  // ── P6-9. reply within 24h bonus ─────────────────────────────────────────
  await test('reply within 24h of last outbound — earns +10 bonus', async () => {
    const template = await createTestTemplate();
    const campaign = await createTestCampaign();
    const lead = await createTestLead();

    const sentAt = new Date(Date.now() - 2 * 60 * 60 * 1000); // 2 hours ago
    await createSentEvent(lead.id, campaign.id, sentAt);

    const replyAt = new Date(Date.now() - 30 * 60 * 1000); // 30 min ago (within 24h)
    await createClassifiedReplyEvent(lead.id, null, replyAt);

    const result = await recalculateLeadScore(lead.id);

    // +20 (reply) + +10 (within 24h) = 30
    assert(
      result.breakdown.some((b) => b.reason === 'reply within 24h of last outbound'),
      'should include 24h bonus in breakdown'
    );
    assert(result.newScore === 30, `expected 30, got ${result.newScore}`);
  });

  // ────────────────────────────────────────────────────────────────────────────
  console.log(`\n${'─'.repeat(40)}`);
  console.log(`  ${passed} passed  ${failed > 0 ? failed + ' FAILED' : '0 failed'}`);
  console.log(`${'─'.repeat(40)}\n`);

  if (failed > 0) process.exit(1);
}

runTests()
  .catch((err) => {
    console.error('Validation script crashed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
