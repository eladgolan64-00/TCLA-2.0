// Conversations router — Phase 8
//
// GET  /api/conversations          — list all conversations (filterable)
// GET  /api/conversations/:id      — single conversation with attempts + escalations
// POST /api/conversations/:id/close   — manually close a conversation
// POST /api/conversations/:id/reopen  — manually reopen a conversation
// POST /api/conversations/evaluate    — manually trigger follow-up evaluation
// POST /api/conversations/process-escalations — manually process Elad's replies

import { Router } from 'express';
import { prisma } from '../db';
import { logger } from '../logger';
import { evaluateFollowups, cancelPendingFollowupAttempts } from '../services/conversation.service';
import { processEscalationReplies } from '../services/escalation.service';

const router = Router();

// ─────────────────────────────────────────────────────────────────────────────
// List conversations
// ─────────────────────────────────────────────────────────────────────────────

router.get('/', async (req, res, next) => {
  try {
    const { status, lead_id, campaign_id, limit = '50', offset = '0' } = req.query;

    const where: Record<string, unknown> = {};
    if (status)    where.status = status;
    if (lead_id)   where.lead_id = lead_id;
    if (campaign_id) where.campaign_id = campaign_id;

    const [conversations, total] = await Promise.all([
      prisma.leadConversation.findMany({
        where,
        include: {
          lead: {
            select: { id: true, first_name: true, last_name: true, email: true, company: true, status: true },
          },
          campaign:          { select: { id: true, name: true } },
          _count:            { select: { followup_attempts: true, escalation_emails: true } },
        },
        orderBy: [
          { next_action_at: 'asc' },
          { updated_at: 'desc' },
        ],
        take:  parseInt(String(limit), 10),
        skip:  parseInt(String(offset), 10),
      }),
      prisma.leadConversation.count({ where }),
    ]);

    res.json({ total, conversations });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Single conversation
// ─────────────────────────────────────────────────────────────────────────────

router.get('/:id', async (req, res, next) => {
  try {
    const conversation = await prisma.leadConversation.findUnique({
      where: { id: req.params.id },
      include: {
        lead: {
          select: {
            id: true, first_name: true, last_name: true, email: true,
            company: true, role: true, status: true, lead_score: true, lead_temperature: true,
          },
        },
        campaign:          { select: { id: true, name: true } },
        followup_attempts: {
          include: {
            draft: { select: { id: true, status: true, subject: true, created_at: true, sent_at: true } },
          },
          orderBy: { attempt_number: 'asc' },
        },
        escalation_emails: {
          orderBy: { created_at: 'desc' },
          select: {
            id: true, reason: true, created_at: true,
            reply_received_at: true, decision_taken: true, email_subject: true,
          },
        },
      },
    });

    if (!conversation) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    res.json(conversation);
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Manual close
// ─────────────────────────────────────────────────────────────────────────────

router.post('/:id/close', async (req, res, next) => {
  try {
    const conv = await prisma.leadConversation.findUnique({ where: { id: req.params.id } });
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    if (conv.status === 'closed') {
      res.json({ message: 'Conversation already closed', id: conv.id });
      return;
    }

    await cancelPendingFollowupAttempts(conv.id);
    await prisma.leadConversation.update({
      where: { id: conv.id },
      data:  { status: 'closed', next_action_at: null, next_action_type: null },
    });

    logger.info('[CONVERSATIONS] Manually closed', { conversationId: conv.id });
    res.json({ message: 'Conversation closed', id: conv.id });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Manual reopen
// ─────────────────────────────────────────────────────────────────────────────

router.post('/:id/reopen', async (req, res, next) => {
  try {
    const conv = await prisma.leadConversation.findUnique({ where: { id: req.params.id } });
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    await prisma.leadConversation.update({
      where: { id: conv.id },
      data: {
        status:           'active',
        followup_count:   0,
        next_action_at:   null,
        next_action_type: null,
      },
    });

    logger.info('[CONVERSATIONS] Manually reopened', { conversationId: conv.id });
    res.json({ message: 'Conversation reopened', id: conv.id });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Manual follow-up evaluation trigger
// ─────────────────────────────────────────────────────────────────────────────

router.post('/evaluate', async (_req, res, next) => {
  try {
    const stats = await evaluateFollowups();
    res.json(stats);
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Manual escalation reply processing trigger
// ─────────────────────────────────────────────────────────────────────────────

router.post('/process-escalations', async (_req, res, next) => {
  try {
    const count = await processEscalationReplies();
    res.json({ processed: count });
  } catch (err) {
    next(err);
  }
});

export default router;
