import 'dotenv/config';
import express from 'express';
import { config } from './config';
import { logger } from './logger';
import { prisma } from './db';
import apiRouter from './routes';
import { errorHandler } from './middleware/error';
import { startScheduler } from './scheduler';
import { startInboxScheduler } from './scheduler/inbox.scheduler';
import { loadSettingsIntoCache } from './services/settings.service';
import { preloadSkills } from './services/skills.service';

const app = express();

app.use(express.json());

// Health check — useful for load balancers and smoke tests
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', env: config.nodeEnv, ts: new Date().toISOString() });
});

app.use('/api', apiRouter);

// Trigger scheduler manually (useful for testing without waiting 10 min)
app.post('/api/scheduler/run', async (_req, res) => {
  const { runScheduledSends } = await import('./scheduler');
  const stats = await runScheduledSends();
  res.json(stats);
});

app.use(errorHandler);

async function main(): Promise<void> {
  // Verify DB connectivity on startup
  await prisma.$connect();
  logger.info('Database connected');

  await loadSettingsIntoCache();
  preloadSkills();

  startScheduler();
  startInboxScheduler();

  app.listen(config.port, () => {
    logger.info(`TCLA API running on http://localhost:${config.port}`);
  });
}

main().catch((err) => {
  logger.error('Failed to start server', { error: err });
  process.exit(1);
});

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down...');
  await prisma.$disconnect();
  process.exit(0);
});
