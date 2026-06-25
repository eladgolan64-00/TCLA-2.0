import { Router } from 'express';
import { config } from '../config';
import leadsRouter from './leads';
import templatesRouter from './templates';
import campaignsRouter from './campaigns';
import draftsRouter from './drafts';
import inboxRouter from './inbox';
import repliesRouter from './replies';
import decisionRouter from './decision';
import scoringRouter from './scoring';
import pipelineRouter from './pipeline';
import dashboardRouter from './dashboard';
import settingsRouter from './settings';
import authRouter from './auth';
import playbookRouter from './playbook';
import dataRouter from './data';
import conversationsRouter from './conversations';
import devRouter from './dev';

const router = Router();

router.use('/leads', leadsRouter);
router.use('/templates', templatesRouter);
router.use('/campaigns', campaignsRouter);
router.use('/drafts', draftsRouter);
router.use('/inbox', inboxRouter);
router.use('/replies', repliesRouter);
router.use('/decision', decisionRouter);
router.use('/scoring', scoringRouter);
router.use('/pipeline', pipelineRouter);
router.use('/dashboard', dashboardRouter);
router.use('/settings', settingsRouter);
router.use('/auth', authRouter);
router.use('/playbook', playbookRouter);
router.use('/data', dataRouter);
router.use('/conversations', conversationsRouter);

// Dev endpoints — guarded internally: 403 in production
if (config.isDev || config.testMode) {
  router.use('/dev', devRouter);
}

export default router;
