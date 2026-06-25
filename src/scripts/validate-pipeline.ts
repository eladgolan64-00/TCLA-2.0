// Pipeline validation script — Phase 7
// Run with: npx ts-node src/scripts/validate-pipeline.ts
//
// Tests all pipeline scenarios against the live database.
// Requires: OPENAI_API_KEY and at least one lead + campaign in the DB.
// Will NOT send any emails. Will NOT auto-approve any drafts.

import { prisma } from '../db';
import { processInboundEvent, processPendingEvents } from '../services/pipeline.service';
import { logger } from '../logger';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function assert(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}${detail ? ' — ' + detail : ''}`);
  }
}

async function findOrCreateTestLead(email: string, status = 'In Sequence') {
  return prisma.lead.upsert({
    where: { email },
    update: {},
    create: {
      email,
      first_name: 'Pipeline',
      last_name: 'Test',
      company: 'TestCo',
      role: 'Tester',
      status,
    },
  });
}

async function findAnyCampaign() {
  return prisma.campaign.findFirst({ where: { status: 'active' } });
}

async function createTestReplyEvent(opts: {
  leadId: string | null;
  campaignId: string | null;
  classificationStatus?: string | null;
  aiClassification?: string | null;
  pipelineStatus?: string | null;
  subject?: string;
  body?: string;
}) {
  return prisma.emailEvent.create({
    data: {
      event_type:            'reply',
      lead_id:               opts.leadId,
      campaign_id:           opts.campaignId,
      subject:               opts.subject ?? 'Re: Quick question',
      body_text:             opts.body ?? 'This is a test reply body with enough words to classify.',
      from_email:            'test@example.com',
      to_email:              'us@ourcompany.com',
      internet_message_id:   `<validate-${Date.now()}-${Math.random().toString(36).slice(2)}@test>`,
      classification_status: opts.classificationStatus ?? null,
      ai_classification:     opts.aiClassification ?? null,
      pipeline_status:       opts.pipelineStatus ?? null,
    },
  });
}

async function cleanup(eventId: string) {
  await prisma.decisionLog.deleteMany({ where: { event_id: eventId } });
  await prisma.draft.deleteMany({ where: { source_event_id: eventId } });
  await prisma.emailEvent.delete({ where: { id: eventId } }).catch(() => {});
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 1: Unmatched event (no lead_id) → skipped
// ─────────────────────────────────────────────────────────────────────────────

async function testUnmatchedEvent() {
  console.log('\nScenario 1: unmatched event (no lead_id) → skipped');
  const event = await createTestReplyEvent({ leadId: null, campaignId: null });
  try {
    const result = await processInboundEvent(event.id);
    assert('status is skipped', result.status === 'skipped');
    assert('reason mentions no lead_id', (result.reason ?? '').includes('lead_id'));
    const updated = await prisma.emailEvent.findUnique({ where: { id: event.id } });
    assert('pipeline_status not changed to processed', updated?.pipeline_status !== 'processed');
  } finally {
    await cleanup(event.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 2: Non-reply event (bounce) → skipped
// ─────────────────────────────────────────────────────────────────────────────

async function testNonReplyEvent() {
  console.log('\nScenario 2: non-reply event (bounce) → skipped');
  const lead     = await findOrCreateTestLead('validate+bounce@example.com');
  const campaign = await findAnyCampaign();
  const event = await prisma.emailEvent.create({
    data: {
      event_type:          'bounce',
      lead_id:             lead.id,
      campaign_id:         campaign?.id ?? null,
      internet_message_id: `<bounce-${Date.now()}@test>`,
      from_email:          'mailer-daemon@example.com',
      to_email:            'us@ourcompany.com',
    },
  });
  try {
    const result = await processInboundEvent(event.id);
    assert('status is skipped', result.status === 'skipped');
    assert('reason mentions event_type', (result.reason ?? '').includes('event_type'));
  } finally {
    await cleanup(event.id);
    await prisma.lead.delete({ where: { id: lead.id } }).catch(() => {});
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 3: Duplicate pipeline run → no re-processing
// ─────────────────────────────────────────────────────────────────────────────

async function testDuplicatePipelineRun() {
  console.log('\nScenario 3: already-processed event → skipped on second run');
  const lead     = await findOrCreateTestLead('validate+dup@example.com');
  const campaign = await findAnyCampaign();
  const event = await createTestReplyEvent({
    leadId:          lead.id,
    campaignId:      campaign?.id ?? null,
    pipelineStatus:  'processed',
    classificationStatus: 'classified',
    aiClassification: 'interested',
  });
  try {
    const result = await processInboundEvent(event.id);
    assert('status is skipped', result.status === 'skipped');
    assert('reason mentions already processed', (result.reason ?? '').includes('already processed'));
    const drafts = await prisma.draft.count({ where: { source_event_id: event.id } });
    assert('no duplicate draft created', drafts === 0);
  } finally {
    await cleanup(event.id);
    await prisma.lead.delete({ where: { id: lead.id } }).catch(() => {});
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 4: needs_review classification → skipped by pipeline
// ─────────────────────────────────────────────────────────────────────────────

async function testNeedsReviewSkipped() {
  console.log('\nScenario 4: classification=needs_review → pipeline skips');
  const lead     = await findOrCreateTestLead('validate+review@example.com');
  const campaign = await findAnyCampaign();
  const event = await createTestReplyEvent({
    leadId:               lead.id,
    campaignId:           campaign?.id ?? null,
    classificationStatus: 'needs_review',
    aiClassification:     'interested',
    aiConfidence:         0.70,
  } as Parameters<typeof createTestReplyEvent>[0] & { aiConfidence?: number });
  try {
    const result = await processInboundEvent(event.id);
    assert('status is skipped', result.status === 'skipped');
    assert('reason mentions human review', (result.reason ?? '').includes('human review'));
    const decision = await prisma.decisionLog.findFirst({ where: { event_id: event.id } });
    assert('no decision created', decision === null);
    const draft = await prisma.draft.findFirst({ where: { source_event_id: event.id } });
    assert('no draft created', draft === null);
  } finally {
    await cleanup(event.id);
    await prisma.lead.delete({ where: { id: lead.id } }).catch(() => {});
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 5: process-pending batch endpoint
// ─────────────────────────────────────────────────────────────────────────────

async function testBatchProcessPending() {
  console.log('\nScenario 5: processPendingEvents() returns valid stats shape');
  const stats = await processPendingEvents();
  assert('stats has total field',     typeof stats.total === 'number');
  assert('stats has processed field', typeof stats.processed === 'number');
  assert('stats has skipped field',   typeof stats.skipped === 'number');
  assert('stats has failed field',    typeof stats.failed === 'number');
  assert('stats has results array',   Array.isArray(stats.results));
  assert('processed + skipped + failed = total',
    stats.processed + stats.skipped + stats.failed === stats.total);
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 6: terminal lead → classification results in needs_review (no draft)
// ─────────────────────────────────────────────────────────────────────────────

async function testTerminalLeadSkipped() {
  console.log('\nScenario 6: terminal lead with pre-classified needs_review → pipeline skips');
  const lead     = await findOrCreateTestLead('validate+terminal@example.com', 'Not Interested');
  const campaign = await findAnyCampaign();
  const event = await createTestReplyEvent({
    leadId:               lead.id,
    campaignId:           campaign?.id ?? null,
    classificationStatus: 'needs_review',
    aiClassification:     'interested',
  });
  try {
    const result = await processInboundEvent(event.id);
    assert('status is skipped (not failed)', result.status === 'skipped');
    const draft = await prisma.draft.findFirst({ where: { source_event_id: event.id } });
    assert('no draft created for terminal lead', draft === null);
    assert('lead status unchanged', (await prisma.lead.findUnique({ where: { id: lead.id } }))?.status === 'Not Interested');
  } finally {
    await cleanup(event.id);
    await prisma.lead.delete({ where: { id: lead.id } }).catch(() => {});
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 7: pipeline failure does not break inbox sync shape
// ─────────────────────────────────────────────────────────────────────────────

async function testPipelineFailureIsolation() {
  console.log('\nScenario 7: processInboundEvent with bogus ID → returns failed, does not throw');
  let threw = false;
  let result: Awaited<ReturnType<typeof processInboundEvent>> | null = null;
  try {
    result = await processInboundEvent('nonexistent-event-id-xyz');
  } catch {
    threw = true;
  }
  assert('function does not throw',      !threw);
  assert('result status is failed',      result?.status === 'failed');
  assert('result contains reason field', typeof result?.reason === 'string');
}

// ─────────────────────────────────────────────────────────────────────────────
// Main runner
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  Phase 7 — Pipeline Validation Script');
  console.log('═══════════════════════════════════════════════════════════');

  await testUnmatchedEvent();
  await testNonReplyEvent();
  await testDuplicatePipelineRun();
  await testNeedsReviewSkipped();
  await testBatchProcessPending();
  await testTerminalLeadSkipped();
  await testPipelineFailureIsolation();

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log('═══════════════════════════════════════════════════════════\n');

  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  logger.error('Validation script crashed', { error: err instanceof Error ? err.message : String(err) });
  prisma.$disconnect().finally(() => process.exit(1));
});
