// Dashboard validation script — Phase 8
// Run with: npx ts-node src/scripts/validate-dashboard.ts
//
// Creates isolated test fixtures, asserts dashboard metric correctness, cleans up.
// Safe to run against a live database — uses prefixed IDs and always cleans up.

import { prisma } from '../db';
import {
  getOverview,
  getCampaignMetrics,
  getFunnel,
  getReviewQueue,
  getActivityFeed,
  FUNNEL_STATUSES,
} from '../services/dashboard.service';
import { logger } from '../logger';

// ─────────────────────────────────────────────────────────────────────────────
// Test runner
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

function assertEq(label: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  assert(label, ok, ok ? undefined : `expected ${String(expected)}, got ${String(actual)}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Fixture helpers
// ─────────────────────────────────────────────────────────────────────────────

const TAG = `validate-dash-${Date.now()}`;

async function createTestCampaign() {
  return prisma.campaign.create({
    data: {
      name: `${TAG}-campaign`,
      status: 'active',
      daily_limit: 50,
      send_window_start: '09:00',
      send_window_end: '17:00',
    },
  });
}

async function createTestLead(suffix: string, overrides: Record<string, unknown> = {}) {
  return prisma.lead.create({
    data: {
      email: `${TAG}-${suffix}@example.com`,
      first_name: 'Dash',
      last_name: 'Test',
      company: 'TestCo',
      status: 'In Sequence',
      ...overrides,
    },
  });
}

async function linkLeadToCampaign(leadId: string, campaignId: string) {
  return prisma.campaignLead.create({
    data: { lead_id: leadId, campaign_id: campaignId, status: 'active' },
  });
}

async function createSentEvent(leadId: string, campaignId: string, subject = 'Hello') {
  return prisma.emailEvent.create({
    data: {
      event_type: 'sent',
      lead_id: leadId,
      campaign_id: campaignId,
      subject,
      internet_message_id: `<${TAG}-sent-${Math.random().toString(36).slice(2)}@test>`,
    },
  });
}

async function createReplyEvent(
  leadId: string,
  campaignId: string,
  opts: {
    classification?: string;
    classificationStatus?: string;
    classifiedAt?: Date;
    classificationReason?: string;
  } = {}
) {
  return prisma.emailEvent.create({
    data: {
      event_type: 'reply',
      lead_id: leadId,
      campaign_id: campaignId,
      subject: 'Re: Hello',
      internet_message_id: `<${TAG}-reply-${Math.random().toString(36).slice(2)}@test>`,
      ai_classification: opts.classification ?? null,
      classification_status: opts.classificationStatus ?? null,
      classified_at: opts.classifiedAt ?? null,
      classification_reason: opts.classificationReason ?? null,
    },
  });
}

async function createDraft(
  leadId: string,
  campaignId: string,
  status: string,
  draftType = 'campaign'
) {
  return prisma.draft.create({
    data: {
      lead_id: leadId,
      campaign_id: campaignId,
      draft_type: draftType,
      subject: 'Test subject',
      body: 'Test body',
      status,
    },
  });
}

async function cleanup(campaignId: string) {
  // Delete in FK-safe order
  await prisma.decisionLog.deleteMany({ where: { lead: { campaign_leads: { some: { campaign_id: campaignId } } } } });
  await prisma.draft.deleteMany({ where: { campaign_id: campaignId } });
  await prisma.emailEvent.deleteMany({ where: { campaign_id: campaignId } });
  await prisma.campaignLead.deleteMany({ where: { campaign_id: campaignId } });
  const leads = await prisma.lead.findMany({
    where: { email: { startsWith: TAG } },
    select: { id: true },
  });
  if (leads.length > 0) {
    await prisma.leadScoreEvent.deleteMany({ where: { lead_id: { in: leads.map((l) => l.id) } } });
    await prisma.lead.deleteMany({ where: { id: { in: leads.map((l) => l.id) } } });
  }
  await prisma.campaign.deleteMany({ where: { name: { startsWith: TAG } } });
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 1: nonexistent campaign_id returns all zeros
// ─────────────────────────────────────────────────────────────────────────────

async function testEmptyScope() {
  console.log('\nScenario 1: nonexistent campaign_id → all zeros');
  const overview = await getOverview({ campaign_id: `nonexistent-${TAG}` });

  assertEq('total_leads = 0',        overview.total_leads, 0);
  assertEq('active_leads = 0',       overview.active_leads, 0);
  assertEq('emails_sent = 0',        overview.emails_sent, 0);
  assertEq('replies = 0',            overview.replies, 0);
  assertEq('unique_repliers = 0',    overview.unique_repliers, 0);
  assertEq('reply_rate = 0',         overview.reply_rate, 0);
  assertEq('pending_drafts = 0',     overview.pending_drafts, 0);

  const funnel = await getFunnel({ campaign_id: `nonexistent-${TAG}` });
  assert('funnel has all stages',    funnel.length === FUNNEL_STATUSES.length);
  assert('funnel all zero counts',   funnel.every((s) => s.count === 0));
  assert('funnel all zero pct',      funnel.every((s) => s.percentage_of_total === 0));

  const campaigns = await getCampaignMetrics({ campaign_id: `nonexistent-${TAG}` });
  assertEq('campaigns list empty',   campaigns.length, 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 2: lead and event counts are correct
// ─────────────────────────────────────────────────────────────────────────────

async function testLeadAndEventCounts() {
  console.log('\nScenario 2: lead + event counts');
  const campaign = await createTestCampaign();

  try {
    const lead1 = await createTestLead('a1', { status: 'Interested' });
    const lead2 = await createTestLead('a2', { status: 'In Sequence' });
    const lead3 = await createTestLead('a3', { status: 'Not Interested' });
    await linkLeadToCampaign(lead1.id, campaign.id);
    await linkLeadToCampaign(lead2.id, campaign.id);
    await linkLeadToCampaign(lead3.id, campaign.id);
    await createSentEvent(lead1.id, campaign.id);
    await createSentEvent(lead2.id, campaign.id);
    await createReplyEvent(lead1.id, campaign.id);

    const overview = await getOverview({ campaign_id: campaign.id });

    assertEq('total_leads = 3',      overview.total_leads, 3);
    assertEq('active_leads = 2',     overview.active_leads, 2);  // Interested + In Sequence
    assertEq('emails_sent = 2',      overview.emails_sent, 2);
    assertEq('replies = 1',          overview.replies, 1);
    assertEq('unique_repliers = 1',  overview.unique_repliers, 1);
    assertEq('interested = 1',       overview.interested, 1);
    assertEq('not_interested = 1',   overview.not_interested, 1);
  } finally {
    await cleanup(campaign.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 3: reply_rate is unique_repliers / leads_with_sent (not raw replies)
// ─────────────────────────────────────────────────────────────────────────────

async function testReplyRateCalculation() {
  console.log('\nScenario 3: reply_rate = unique_repliers / leads_with_sent');
  const campaign = await createTestCampaign();

  try {
    const lead1 = await createTestLead('b1');
    const lead2 = await createTestLead('b2');
    const lead3 = await createTestLead('b3');
    await linkLeadToCampaign(lead1.id, campaign.id);
    await linkLeadToCampaign(lead2.id, campaign.id);
    await linkLeadToCampaign(lead3.id, campaign.id);

    // All 3 leads received emails
    await createSentEvent(lead1.id, campaign.id);
    await createSentEvent(lead2.id, campaign.id);
    await createSentEvent(lead3.id, campaign.id);

    // lead1 replied TWICE — should still count as 1 unique replier
    await createReplyEvent(lead1.id, campaign.id);
    await createReplyEvent(lead1.id, campaign.id);

    const overview = await getOverview({ campaign_id: campaign.id });

    assertEq('emails_sent = 3',       overview.emails_sent, 3);
    assertEq('replies = 2',           overview.replies, 2);          // raw count
    assertEq('unique_repliers = 1',   overview.unique_repliers, 1);  // 1 distinct lead
    // reply_rate = 1/3 ≈ 0.3333
    assert('reply_rate ≈ 0.3333',
      Math.abs(overview.reply_rate - 0.3333) < 0.0001,
      String(overview.reply_rate));
    assert('reply_rate < 1', overview.reply_rate < 1);
  } finally {
    await cleanup(campaign.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 4: funnel percentages sum to ≤ 100% and match lead status distribution
// ─────────────────────────────────────────────────────────────────────────────

async function testFunnelPercentages() {
  console.log('\nScenario 4: funnel percentages');
  const campaign = await createTestCampaign();

  try {
    const lead1 = await createTestLead('c1', { status: 'New' });
    const lead2 = await createTestLead('c2', { status: 'New' });
    const lead3 = await createTestLead('c3', { status: 'Interested' });
    await linkLeadToCampaign(lead1.id, campaign.id);
    await linkLeadToCampaign(lead2.id, campaign.id);
    await linkLeadToCampaign(lead3.id, campaign.id);

    const funnel = await getFunnel({ campaign_id: campaign.id });

    assert('funnel length matches FUNNEL_STATUSES', funnel.length === FUNNEL_STATUSES.length);

    const newStage   = funnel.find((s) => s.status === 'New');
    const interStage = funnel.find((s) => s.status === 'Interested');

    assertEq('New count = 2',        newStage?.count, 2);
    assertEq('Interested count = 1', interStage?.count, 1);
    // 2/3 ≈ 66.67%
    assert('New pct ≈ 66.67', Math.abs((newStage?.percentage_of_total ?? 0) - 66.67) < 0.01,
      String(newStage?.percentage_of_total));
    // 1/3 ≈ 33.33%
    assert('Interested pct ≈ 33.33', Math.abs((interStage?.percentage_of_total ?? 0) - 33.33) < 0.01,
      String(interStage?.percentage_of_total));

    const totalPct = funnel.reduce((s, f) => s + f.percentage_of_total, 0);
    assert('total percentage ≤ 100', totalPct <= 100.01, String(totalPct));
  } finally {
    await cleanup(campaign.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 5: draft counts in overview
// ─────────────────────────────────────────────────────────────────────────────

async function testDraftCounts() {
  console.log('\nScenario 5: draft counts');
  const campaign = await createTestCampaign();

  try {
    const lead1 = await createTestLead('d1');
    const lead2 = await createTestLead('d2');
    const lead3 = await createTestLead('d3');
    await linkLeadToCampaign(lead1.id, campaign.id);
    await linkLeadToCampaign(lead2.id, campaign.id);
    await linkLeadToCampaign(lead3.id, campaign.id);

    await createDraft(lead1.id, campaign.id, 'pending');
    await createDraft(lead2.id, campaign.id, 'approved');
    await createDraft(lead3.id, campaign.id, 'failed');

    const overview = await getOverview({ campaign_id: campaign.id });

    assertEq('pending_drafts = 1',   overview.pending_drafts, 1);
    assertEq('approved_drafts = 1',  overview.approved_drafts, 1);
    assertEq('failed_drafts = 1',    overview.failed_drafts, 1);
  } finally {
    await cleanup(campaign.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 6: review queue counts
// ─────────────────────────────────────────────────────────────────────────────

async function testReviewQueue() {
  console.log('\nScenario 6: review queue shape');
  const queue = await getReviewQueue();

  assert('pending_classification_review is number', typeof queue.pending_classification_review === 'number');
  assert('pending_reply_drafts is number',          typeof queue.pending_reply_drafts === 'number');
  assert('failed_classifications is number',        typeof queue.failed_classifications === 'number');
  assert('failed_drafts is number',                 typeof queue.failed_drafts === 'number');
  assert('unmatched_inbox_events is number',        typeof queue.unmatched_inbox_events === 'number');
  assert('all values ≥ 0', Object.values(queue).every((v) => v >= 0));
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 7: time filter excludes out-of-range events
// ─────────────────────────────────────────────────────────────────────────────

async function testTimeFilter() {
  console.log('\nScenario 7: time filter excludes out-of-range events');
  const campaign = await createTestCampaign();

  try {
    const lead1 = await createTestLead('e1');
    await linkLeadToCampaign(lead1.id, campaign.id);
    await createSentEvent(lead1.id, campaign.id);
    await createReplyEvent(lead1.id, campaign.id);

    // Filter to a past date range that contains no events
    const past = new Date('2000-01-01');
    const pastEnd = new Date('2000-01-02');
    const overview = await getOverview({ campaign_id: campaign.id, from: past, to: pastEnd });

    assertEq('emails_sent = 0 in past range', overview.emails_sent, 0);
    assertEq('replies = 0 in past range',     overview.replies, 0);
    assertEq('unique_repliers = 0 past range', overview.unique_repliers, 0);
    assertEq('reply_rate = 0 in past range',  overview.reply_rate, 0);

    // Filter to a future date range that includes the events
    const future = new Date(Date.now() - 60_000); // 1 min ago
    const overviewNow = await getOverview({ campaign_id: campaign.id, from: future });
    assertEq('emails_sent = 1 in current range', overviewNow.emails_sent, 1);
    assertEq('replies = 1 in current range',     overviewNow.replies, 1);
  } finally {
    await cleanup(campaign.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 8: campaign metrics shape and lead_total
// ─────────────────────────────────────────────────────────────────────────────

async function testCampaignMetrics() {
  console.log('\nScenario 8: campaign metrics shape');
  const campaign = await createTestCampaign();

  try {
    const lead1 = await createTestLead('f1', { status: 'Interested' });
    const lead2 = await createTestLead('f2');
    await linkLeadToCampaign(lead1.id, campaign.id);
    await linkLeadToCampaign(lead2.id, campaign.id);
    await createSentEvent(lead1.id, campaign.id);
    await createSentEvent(lead2.id, campaign.id);
    await createReplyEvent(lead2.id, campaign.id);

    const metrics = await getCampaignMetrics({ campaign_id: campaign.id });

    assertEq('one campaign returned',    metrics.length, 1);
    const m = metrics[0];
    assertEq('campaign_id matches',      m.campaign_id, campaign.id);
    assertEq('leads_total = 2',          m.leads_total, 2);
    assertEq('emails_sent = 2',          m.emails_sent, 2);
    assertEq('unique_repliers = 1',      m.unique_repliers, 1);
    assertEq('interested = 1',           m.interested, 1);
    // reply_rate = 1/2 = 0.5
    assert('reply_rate = 0.5',           m.reply_rate === 0.5, String(m.reply_rate));
    assert('has bounce_count',           typeof m.bounce_count === 'number');
    assert('has suppressed_count',       typeof m.suppressed_count === 'number');
  } finally {
    await cleanup(campaign.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 9: activity feed returns valid items
// ─────────────────────────────────────────────────────────────────────────────

async function testActivityFeed() {
  console.log('\nScenario 9: activity feed');
  const campaign = await createTestCampaign();

  try {
    const lead1 = await createTestLead('g1');
    await linkLeadToCampaign(lead1.id, campaign.id);
    await createSentEvent(lead1.id, campaign.id, 'Activity test subject');
    await createReplyEvent(lead1.id, campaign.id, {
      classification: 'interested',
      classificationStatus: 'classified',
      classifiedAt: new Date(),
      classificationReason: 'Lead expressed interest',
    });
    await createDraft(lead1.id, campaign.id, 'pending', 'reply');

    const items = await getActivityFeed(50, { campaign_id: campaign.id });

    assert('activity has items',           items.length > 0);
    assert('all have type field',          items.every((i) => typeof i.type === 'string'));
    assert('all have title field',         items.every((i) => typeof i.title === 'string'));
    assert('all have description field',   items.every((i) => typeof i.description === 'string'));
    assert('all have created_at string',   items.every((i) => typeof i.created_at === 'string'));
    assert('created_at is valid ISO date', items.every((i) => !isNaN(new Date(i.created_at).getTime())));

    const types = new Set(items.map((i) => i.type));
    assert('has email_sent type',    types.has('email_sent'));
    assert('has reply_received type', types.has('reply_received'));
    assert('has classified type',    types.has('classified'));
    assert('has draft_created type', types.has('draft_created'));

    // Verify sorted descending by created_at
    for (let i = 1; i < items.length; i++) {
      const prev = new Date(items[i - 1].created_at).getTime();
      const curr = new Date(items[i].created_at).getTime();
      assert(`items[${i}] ≤ items[${i - 1}] chronologically`, prev >= curr);
    }
  } finally {
    await cleanup(campaign.id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scenario 10: overview response shape validation (all required fields present)
// ─────────────────────────────────────────────────────────────────────────────

async function testOverviewShape() {
  console.log('\nScenario 10: overview response shape');
  const overview = await getOverview({});

  const requiredFields: (keyof typeof overview)[] = [
    'total_leads', 'active_leads', 'emails_sent', 'replies',
    'unique_repliers', 'reply_rate', 'interested', 'clarifying',
    'soft_opportunities', 'meetings_scheduling', 'meetings_scheduled',
    'rfp_requested', 'not_interested', 'bounce_count', 'suppressed_count',
    'hot_leads', 'warm_leads', 'cold_leads', 'pending_review',
    'pending_drafts', 'approved_drafts', 'failed_drafts',
  ];

  for (const field of requiredFields) {
    assert(`${field} is a number`, typeof overview[field] === 'number', String(overview[field]));
  }

  assert('reply_rate is between 0 and 1 (capped)',
    overview.reply_rate >= 0 && overview.reply_rate <= 1,
    String(overview.reply_rate));
}

// ─────────────────────────────────────────────────────────────────────────────
// Main runner
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  Phase 8 — Dashboard Metrics Validation Script');
  console.log('═══════════════════════════════════════════════════════════');

  await testEmptyScope();
  await testLeadAndEventCounts();
  await testReplyRateCalculation();
  await testFunnelPercentages();
  await testDraftCounts();
  await testReviewQueue();
  await testTimeFilter();
  await testCampaignMetrics();
  await testActivityFeed();
  await testOverviewShape();

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log('═══════════════════════════════════════════════════════════\n');

  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  logger.error('Validation script crashed', {
    error: err instanceof Error ? err.message : String(err),
  });
  prisma.$disconnect().finally(() => process.exit(1));
});
