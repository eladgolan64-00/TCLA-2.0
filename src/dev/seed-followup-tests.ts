// Development-only seed — creates 9 LeadConversation test scenarios with
// next_action_at in the past so evaluateFollowups() processes them immediately.
//
// Run standalone:  npx ts-node src/dev/seed-followup-tests.ts
// Or via API:      POST /api/dev/followups/seed-scenarios   (dev mode only)
// Clean up:        DELETE /api/dev/followups/seed-scenarios

import { prisma } from '../db';
import { logger } from '../logger';

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const TEST_EMAIL_DOMAIN = '@test-followup.tcla';
const now              = () => new Date();
const hoursAgo         = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000);

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface ScenarioRecord {
  scenario: string;
  leadId: string;
  conversationId: string;
  notes: string;
}

export interface SeedResult {
  campaign: { id: string; name: string };
  scenarios: ScenarioRecord[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

async function ensureTestCampaign(): Promise<string> {
  const existing = await prisma.campaign.findFirst({
    where: { name: 'TEST — Follow-up Scenarios' },
  });
  if (existing) return existing.id;

  const campaign = await prisma.campaign.create({
    data: {
      name:               'TEST — Follow-up Scenarios',
      status:             'active',
      daily_limit:        100,
      send_window_start:  '08:00',
      send_window_end:    '18:00',
      timezone:           'UTC',
    },
  });
  return campaign.id;
}

async function upsertLead(
  email: string,
  firstName: string,
  leadStatus: string,
  suppressed = false,
): Promise<string> {
  const existing = await prisma.lead.findUnique({ where: { email } });
  if (existing) {
    await prisma.lead.update({
      where: { id: existing.id },
      data: { status: leadStatus, email_suppressed: suppressed },
    });
    return existing.id;
  }
  const lead = await prisma.lead.create({
    data: {
      first_name:      firstName,
      last_name:       'Test',
      email,
      company:         'Test Corp',
      role:            'Manager',
      status:          leadStatus,
      email_suppressed: suppressed,
    },
  });
  return lead.id;
}

async function wipeLeadData(leadId: string): Promise<void> {
  const convs = await prisma.leadConversation.findMany({
    where:  { lead_id: leadId },
    select: { id: true },
  });
  for (const c of convs) {
    await prisma.followupAttempt.deleteMany({ where: { conversation_id: c.id } });
    await prisma.escalationEmail.deleteMany({ where: { conversation_id: c.id } });
  }
  await prisma.leadConversation.deleteMany({ where: { lead_id: leadId } });
  await prisma.draft.deleteMany({ where: { lead_id: leadId, draft_type: 'followup' } });
  await prisma.emailEvent.deleteMany({ where: { lead_id: leadId } });
}

// ─────────────────────────────────────────────────────────────────────────────
// Seed
// ─────────────────────────────────────────────────────────────────────────────

export async function seedFollowupScenarios(): Promise<SeedResult> {
  const campaignId = await ensureTestCampaign();
  const scenarios: ScenarioRecord[] = [];

  // ── Scenario 1: interested — waiting_reply, due now ───────────────────────
  // evaluateFollowups() should create a follow-up draft (attempt #1).
  {
    const leadId = await upsertLead(`s1-interested${TEST_EMAIL_DOMAIN}`, 'Alice', 'In Sequence');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'waiting_reply',
        last_classification:  'interested',
        next_action_at:       hoursAgo(1),
        next_action_type:     'create_followup_draft',
        followup_count:       0,
        max_followups:        2,
        awaiting_reply_since: hoursAgo(2),
      },
    });
    scenarios.push({
      scenario:        '1 — interested, waiting_reply due now',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: 1 follow-up draft created (pending), followup_count→1, status→followup_due',
    });
  }

  // ── Scenario 2: clarifying — due now ─────────────────────────────────────
  // evaluateFollowups() should create a follow-up draft (attempt #1, max=1).
  {
    const leadId = await upsertLead(`s2-clarifying${TEST_EMAIL_DOMAIN}`, 'Bob', 'In Sequence');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'waiting_reply',
        last_classification:  'clarifying',
        next_action_at:       hoursAgo(1),
        next_action_type:     'create_followup_draft',
        followup_count:       0,
        max_followups:        1,
        awaiting_reply_since: hoursAgo(2),
      },
    });
    scenarios.push({
      scenario:        '2 — clarifying, due now',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: 1 follow-up draft created (pending), followup_count→1, status→followup_due',
    });
  }

  // ── Scenario 3: meeting_intent — exhausted ────────────────────────────────
  // followup_count equals max_followups → exhausted path → Elad escalation.
  // In TEST_MODE the email is logged, not sent.
  {
    const leadId = await upsertLead(`s3-meeting${TEST_EMAIL_DOMAIN}`, 'Carol', 'Meeting Scheduled');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'waiting_reply',
        last_classification:  'meeting_intent',
        next_action_at:       hoursAgo(1),
        next_action_type:     'create_followup_draft',
        followup_count:       2,   // already at max
        max_followups:        2,
        awaiting_reply_since: hoursAgo(2),
      },
    });
    scenarios.push({
      scenario:        '3 — meeting_intent, exhausted (count=max=2)',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: status→exhausted, escalation email logged (TEST_MODE) or sent, EscalationEmail row created',
    });
  }

  // ── Scenario 4: rfp_requested — exhausted ────────────────────────────────
  {
    const leadId = await upsertLead(`s4-rfp${TEST_EMAIL_DOMAIN}`, 'Dave', 'RFP Requested');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'waiting_reply',
        last_classification:  'rfp_requested',
        next_action_at:       hoursAgo(1),
        next_action_type:     'create_followup_draft',
        followup_count:       2,
        max_followups:        2,
        awaiting_reply_since: hoursAgo(2),
      },
    });
    scenarios.push({
      scenario:        '4 — rfp_requested, exhausted',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: status→exhausted, escalation email logged (TEST_MODE) or sent',
    });
  }

  // ── Scenario 5: soft_opportunity — elad_reminder due ─────────────────────
  // 45-day nurture window elapsed; Elad should be reminded.
  {
    const leadId = await upsertLead(`s5-soft${TEST_EMAIL_DOMAIN}`, 'Eve', 'In Sequence');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:             leadId,
        campaign_id:         campaignId,
        status:              'paused',
        last_classification: 'soft_opportunity',
        next_action_at:      hoursAgo(1),
        next_action_type:    'elad_reminder',
        followup_count:      0,
        max_followups:       0,
      },
    });
    scenarios.push({
      scenario:        '5 — soft_opportunity, elad_reminder due',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: escalation email logged (TEST_MODE) or sent, next_action_at→null, escalation_sent_at set',
    });
  }

  // ── Scenario 6: out_of_office — ooo_review due ────────────────────────────
  // OOO period has elapsed; create a follow-up draft for human approval.
  {
    const leadId = await upsertLead(`s6-ooo${TEST_EMAIL_DOMAIN}`, 'Frank', 'In Sequence');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'paused',
        last_classification:  'out_of_office',
        next_action_at:       hoursAgo(1),
        next_action_type:     'ooo_review',
        followup_count:       0,
        max_followups:        1,
        awaiting_reply_since: hoursAgo(48),
      },
    });
    scenarios.push({
      scenario:        '6 — out_of_office, ooo_review due',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: OOO follow-up draft created (pending), FollowupAttempt row created, status→followup_due',
    });
  }

  // ── Scenario 7: terminal lead — must be skipped and closed ───────────────
  // Lead status = "Do Not Contact" → evaluator must close conversation, no draft.
  {
    const leadId = await upsertLead(`s7-terminal${TEST_EMAIL_DOMAIN}`, 'Grace', 'Do Not Contact');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'waiting_reply',
        last_classification:  'interested',
        next_action_at:       hoursAgo(1),
        next_action_type:     'create_followup_draft',
        followup_count:       0,
        max_followups:        2,
        awaiting_reply_since: hoursAgo(2),
      },
    });
    scenarios.push({
      scenario:        '7 — terminal lead (Do Not Contact), must be closed',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: "TERMINAL LEAD" logged, status→closed, NO draft created, stats.closed++',
    });
  }

  // ── Scenario 8: duplicate prevention ─────────────────────────────────────
  // A FollowupAttempt for attempt_number=1 already exists (draft_created status).
  // evaluateFollowups() must NOT create a second draft.
  {
    const leadId = await upsertLead(`s8-duplicate${TEST_EMAIL_DOMAIN}`, 'Henry', 'In Sequence');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'waiting_reply',
        last_classification:  'interested',
        next_action_at:       hoursAgo(1),
        next_action_type:     'create_followup_draft',
        followup_count:       0,
        max_followups:        2,
        awaiting_reply_since: hoursAgo(2),
      },
    });
    // Pre-create the draft + attempt that the evaluator would have created
    const existingDraft = await prisma.draft.create({
      data: {
        lead_id:         leadId,
        campaign_id:     campaignId,
        conversation_id: conv.id,
        draft_type:      'followup',
        subject:         'Pre-existing follow-up draft (test)',
        body:            'This draft was already created — a second one must NOT be created.',
        status:          'pending',
      },
    });
    await prisma.followupAttempt.create({
      data: {
        conversation_id: conv.id,
        attempt_number:  1,
        draft_id:        existingDraft.id,
        status:          'draft_created',
        executed_at:     hoursAgo(0.5),
      },
    });
    scenarios.push({
      scenario:        '8 — duplicate prevention (attempt #1 already exists)',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: "Attempt already exists" logged, NO second draft created, timer cleared, stats.skipped++',
    });
  }

  // ── Scenario 9: newer inbound reply present — timer must be cleared ───────
  // An EmailEvent arrived AFTER awaiting_reply_since → evaluator must skip, not create draft.
  {
    const leadId = await upsertLead(`s9-newer-reply${TEST_EMAIL_DOMAIN}`, 'Iris', 'In Sequence');
    await wipeLeadData(leadId);
    const conv = await prisma.leadConversation.create({
      data: {
        lead_id:              leadId,
        campaign_id:          campaignId,
        status:               'waiting_reply',
        last_classification:  'interested',
        next_action_at:       hoursAgo(1),
        next_action_type:     'create_followup_draft',
        followup_count:       0,
        max_followups:        2,
        awaiting_reply_since: hoursAgo(2),
      },
    });
    // Newer reply arrived 30 minutes ago (after awaiting_reply_since = 2h ago)
    await prisma.emailEvent.create({
      data: {
        lead_id:    leadId,
        event_type: 'reply',
        from_email: 'iris.test@testcorp.example',
        subject:    'Re: test (newer reply)',
        body_text:  'Thanks for reaching out — let me get back to you.',
        created_at: hoursAgo(0.5),
      },
    });
    scenarios.push({
      scenario:        '9 — newer inbound reply exists (timer cleared, no draft)',
      leadId,
      conversationId:  conv.id,
      notes:           'Expect: "Newer reply found — stale timer cleared" logged, NO draft, stats.skipped++',
    });
  }

  logger.info('[SEED] Follow-up test scenarios created', {
    count: scenarios.length,
    campaignId,
  });

  return {
    campaign:  { id: campaignId, name: 'TEST — Follow-up Scenarios' },
    scenarios,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Cleanup
// ─────────────────────────────────────────────────────────────────────────────

export async function cleanupFollowupScenarios(): Promise<{ leadsDeleted: number; campaignDeleted: boolean }> {
  const leads = await prisma.lead.findMany({
    where:  { email: { contains: TEST_EMAIL_DOMAIN } },
    select: { id: true },
  });

  for (const { id: leadId } of leads) {
    await wipeLeadData(leadId);
  }

  const { count: leadsDeleted } = await prisma.lead.deleteMany({
    where: { email: { contains: TEST_EMAIL_DOMAIN } },
  });

  const campaignResult = await prisma.campaign.deleteMany({
    where: { name: 'TEST — Follow-up Scenarios' },
  });

  logger.info('[SEED] Test data cleaned up', { leadsDeleted, campaignDeleted: campaignResult.count > 0 });

  return { leadsDeleted, campaignDeleted: campaignResult.count > 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI entrypoint — run with:  npx ts-node src/dev/seed-followup-tests.ts
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n=== TCLA Follow-up Test Seed ===\n');
  const result = await seedFollowupScenarios();

  console.log(`Campaign: ${result.campaign.name}  (id: ${result.campaign.id})\n`);
  console.log('Scenarios created:');
  for (const s of result.scenarios) {
    console.log(`\n  [${s.scenario}]`);
    console.log(`    Lead:         ${s.leadId}`);
    console.log(`    Conversation: ${s.conversationId}`);
    console.log(`    Expected:     ${s.notes}`);
  }

  console.log('\n─────────────────────────────────────────────────────────');
  console.log('Next steps:');
  console.log('  1. Set TEST_MODE=true in your .env (prevents real email sends)');
  console.log('  2. Run the evaluator:');
  console.log('       curl -s -X POST http://localhost:3000/api/dev/followups/evaluate-now | npx json');
  console.log('       — OR —');
  console.log('       npm run followups:evaluate');
  console.log('  3. Check results in Prisma Studio:  npm run db:studio');
  console.log('  4. Clean up:  curl -X DELETE http://localhost:3000/api/dev/followups/seed-scenarios');
  console.log('─────────────────────────────────────────────────────────\n');

  await prisma.$disconnect();
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
