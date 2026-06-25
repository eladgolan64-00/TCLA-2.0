import { prisma } from '../db';

async function clearData() {
  console.log('Starting data clear (preserving Settings, ReplyPlaybook, Drafts)...');

  // Disable FK checks for SQLite so orphaned Draft rows don't block deletions
  await prisma.$executeRawUnsafe('PRAGMA foreign_keys = OFF');

  try {
    await prisma.$transaction([
      prisma.leadScoreEvent.deleteMany(),
      prisma.decisionLog.deleteMany(),
      prisma.inboxCheckpoint.deleteMany(),
      prisma.campaignLead.deleteMany(),
      prisma.draft.deleteMany(),
      prisma.emailEvent.deleteMany(),
      prisma.campaignStep.deleteMany(),
      prisma.campaign.deleteMany(),
      prisma.lead.deleteMany(),
      prisma.template.deleteMany(),
    ]);

    console.log('All data cleared successfully.');
    console.log('Preserved: Setting, ReplyPlaybookCase, ReplyPlaybookReviewItem');
  } finally {
    await prisma.$executeRawUnsafe('PRAGMA foreign_keys = ON');
    await prisma.$disconnect();
  }
}

clearData().catch((err) => {
  console.error('Error during data clear:', err);
  process.exit(1);
});
