import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { adminAuth } from '../middleware/admin';
import { prisma } from '../db';
import { config } from '../config';
import { getSetting } from '../services/settings.service';

const router = Router();

// POST /api/data/clear — wipe all operational data while preserving
// Templates, Settings, and ReplyPlaybookCases.
router.post('/clear', adminAuth, async (_req, res) => {
  try {
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 1. Delete leaf-level score events (FK → Lead)
      await tx.leadScoreEvent.deleteMany();

      // 2. Delete decision logs (FK → EmailEvent, Lead, Draft)
      await tx.decisionLog.deleteMany();

      // 3. Delete review queue items (no FK dependencies)
      await tx.replyPlaybookReviewItem.deleteMany();

      // 4. Phase 8: Delete followup attempts (FK → LeadConversation, Draft)
      await tx.followupAttempt.deleteMany();

      // 5. Phase 8: Delete escalation emails (FK → LeadConversation, Lead)
      await tx.escalationEmail.deleteMany();

      // 6. Phase 8: Null out Draft.conversation_id before deleting LeadConversation
      await tx.draft.updateMany({ data: { conversation_id: null } });

      // 7. Phase 8: Delete lead conversations (FK → Lead, Campaign)
      await tx.leadConversation.deleteMany();

      // 8. Break circular FK: Draft.source_event_id ↔ EmailEvent
      await tx.draft.updateMany({ data: { source_event_id: null } });

      // 9. Break circular FK: EmailEvent.draft_id ↔ Draft
      await tx.emailEvent.updateMany({ data: { draft_id: null } });

      // 10. Delete drafts (FK → Lead, Campaign, CampaignStep)
      await tx.draft.deleteMany();

      // 11. Delete email events / inbox / activity (FK → Lead, Campaign)
      await tx.emailEvent.deleteMany();

      // 12. Delete inbox sync checkpoints
      await tx.inboxCheckpoint.deleteMany();

      // 13. Delete campaign–lead join rows (FK → Lead, Campaign)
      // NOTE: checkpoint is intentionally re-created below (outside tx) so the
      // next sync starts from "now" and does not re-pull 7-day Outlook history.
      await tx.campaignLead.deleteMany();

      // 14. Delete campaign steps (FK → Campaign, Template — Template is kept)
      await tx.campaignStep.deleteMany();

      // 15. Delete campaigns
      await tx.campaign.deleteMany();

      // 16. Delete leads (all contact + history data gone)
      await tx.lead.deleteMany();
    });

    // Re-anchor the checkpoint to "now" so the next sync does not re-pull
    // 7 days of Outlook history and re-populate scores on freshly-added leads.
    const account = getSetting('outlook_user_email') ?? config.outlookUserEmail;
    if (account) {
      await prisma.inboxCheckpoint.upsert({
        where: { account },
        create: { account, last_fetched_at: new Date() },
        update: { last_fetched_at: new Date() },
      });
    }

    res.json({ ok: true, message: 'All operational data cleared successfully.' });
  } catch (err) {
    console.error('[data/clear] error:', err);
    res.status(500).json({ error: 'Failed to clear data', detail: String(err) });
  }
});

export default router;
