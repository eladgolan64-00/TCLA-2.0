// Inbox scheduler — fetches new messages from Outlook every 5 minutes.
// An in-process lock prevents overlapping runs (same pattern as send scheduler).
// Phase 7: after a successful sync that matched new reply events, the pipeline
// is triggered asynchronously (fire-and-forget). Pipeline failures never affect
// the inbox sync result.

import cron from 'node-cron';
import { logger } from '../logger';
import { fetchAndProcessInbox, InboxSyncStats } from '../services/inbox.service';
import { processPendingEvents } from '../services/pipeline.service';

let isRunning = false;

export async function runInboxSync(): Promise<InboxSyncStats> {
  if (isRunning) {
    logger.info('[INBOX SCHEDULER] Previous run still in progress — skipping this tick');
    return { processed: 0, matched: 0, unmatched: 0, skipped: 0, failed: 0 };
  }

  isRunning = true;
  let stats: InboxSyncStats;
  try {
    stats = await fetchAndProcessInbox();
  } finally {
    isRunning = false;
  }

  // Phase 7: trigger pipeline for any newly-matched reply events.
  // Fire-and-forget: inbox sync has already released its lock and returned stats.
  // Pipeline errors are caught and logged; they never propagate to the caller.
  if (stats.matched > 0) {
    setImmediate(() => {
      processPendingEvents().catch((err) => {
        logger.error('[INBOX SCHEDULER] Pipeline auto-trigger failed (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    });
  }

  return stats;
}

export function startInboxScheduler(): void {
  cron.schedule('*/5 * * * *', () => {
    runInboxSync().catch((err) => {
      logger.error('[INBOX SCHEDULER] Unhandled error in scheduled run', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });

  logger.info('[INBOX SCHEDULER] Inbox scheduler started — runs every 5 minutes');
}
