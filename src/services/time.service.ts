// Timezone-aware helpers for send-window checks and daily-limit counting.
// Uses the built-in Intl API — no extra dependencies required.

import { prisma } from '../db';

function parseTimeToMinutes(timeStr: string): number {
  const [h = '0', m = '0'] = timeStr.split(':');
  return parseInt(h, 10) * 60 + parseInt(m, 10);
}

// Returns the current clock time (hours + minutes) in the given IANA timezone.
function getCurrentMinutesInTimezone(timezone: string): number {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const h = parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10);
  const m = parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10);
  // Some TZs return hour=24 for midnight
  return (h === 24 ? 0 : h) * 60 + m;
}

export function isWithinSendWindow(
  start: string,
  end: string,
  timezone: string
): boolean {
  try {
    const current = getCurrentMinutesInTimezone(timezone);
    return current >= parseTimeToMinutes(start) && current < parseTimeToMinutes(end);
  } catch {
    // Unknown timezone — fail safe (do not send)
    return false;
  }
}

// Computes the UTC start/end of "today" in the given timezone.
// Strategy: get the offset between local and UTC at the current moment,
// then anchor midnight to UTC accordingly.
function getDayBoundsUTC(timezone: string): { start: Date; end: Date } {
  const now = new Date();

  // Get the UTC offset for this timezone right now (local - UTC) in minutes
  const utcStr = now.toLocaleString('en-US', { timeZone: 'UTC' });
  const tzStr = now.toLocaleString('en-US', { timeZone: timezone });
  const utcMs = new Date(utcStr).getTime();
  const tzMs = new Date(tzStr).getTime();
  const offsetMs = tzMs - utcMs;

  // Shift now into local time, zero out the time portion, then shift back to UTC
  const localNow = new Date(now.getTime() + offsetMs);

  const startLocal = new Date(localNow);
  startLocal.setHours(0, 0, 0, 0);

  const endLocal = new Date(localNow);
  endLocal.setHours(23, 59, 59, 999);

  return {
    start: new Date(startLocal.getTime() - offsetMs),
    end: new Date(endLocal.getTime() - offsetMs),
  };
}

// Count emails successfully sent today (in campaign timezone) for a given campaign.
export async function countTodaySentForCampaign(
  campaignId: string,
  timezone: string
): Promise<number> {
  const { start, end } = getDayBoundsUTC(timezone);

  return prisma.emailEvent.count({
    where: {
      campaign_id: campaignId,
      event_type: 'sent',
      created_at: { gte: start, lte: end },
    },
  });
}
