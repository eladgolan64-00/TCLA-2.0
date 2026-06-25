// Dashboard Metrics Service — Phase 8
// All functions are read-only. No DB mutations.
//
// Entry points:
//   getOverview(filter)          — aggregate metrics across all (or one) campaign
//   getCampaignMetrics(filter)   — per-campaign breakdown
//   getFunnel(filter)            — lead counts by status stage
//   getReviewQueue()             — current pending review queue sizes
//   getActivityFeed(limit, filter) — recent event/draft activity

import { Prisma } from '@prisma/client';
import { prisma } from '../db';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface TimeFilter {
  from?: Date;
  to?: Date;
  campaign_id?: string;
}

export interface OverviewMetrics {
  total_leads: number;
  active_leads: number;
  emails_sent: number;
  replies: number;
  unique_repliers: number;
  reply_rate: number;
  interested: number;
  clarifying: number;
  soft_opportunities: number;
  meetings_scheduling: number;
  meetings_scheduled: number;
  rfp_requested: number;
  not_interested: number;
  bounce_count: number;
  suppressed_count: number;
  hot_leads: number;
  warm_leads: number;
  cold_leads: number;
  pending_review: number;
  pending_drafts: number;
  approved_drafts: number;
  failed_drafts: number;
}

export interface CampaignMetric {
  campaign_id: string;
  campaign_name: string;
  campaign_status: string;
  leads_total: number;
  emails_sent: number;
  unique_repliers: number;
  reply_rate: number;
  interested: number;
  meetings_scheduled: number;
  rfp_requested: number;
  bounce_count: number;
  suppressed_count: number;
  pending_drafts: number;
  failed_drafts: number;
}

export interface FunnelStage {
  status: string;
  count: number;
  percentage_of_total: number;
}

export interface ReviewQueue {
  pending_classification_review: number;
  pending_reply_drafts: number;
  failed_classifications: number;
  failed_drafts: number;
  unmatched_inbox_events: number;
}

export type ActivityType =
  | 'email_sent'
  | 'reply_received'
  | 'classified'
  | 'draft_created'
  | 'draft_failed'
  | 'lead_updated';

export interface ActivityItem {
  type: ActivityType;
  lead_id: string | null;
  campaign_id: string | null;
  title: string;
  description: string;
  created_at: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const TERMINAL_STATUSES = [
  'Meeting Scheduled',
  'RFP Requested',
  'Closed Won',
  'Bounce',
  'Do Not Contact',
  'Not Interested',
];

export const FUNNEL_STATUSES = [
  'New',
  'In Sequence',
  'Replied',
  'Interested',
  'Clarifying',
  'Soft Opportunity',
  'Meeting Scheduling',
  'Meeting Scheduled',
  'RFP Requested',
  'Not Interested',
  'Bounce',
  'Do Not Contact',
] as const;

// ─────────────────────────────────────────────────────────────────────────────
// Filter builders
// ─────────────────────────────────────────────────────────────────────────────

function buildEventWhere(f: TimeFilter): Prisma.EmailEventWhereInput {
  const w: Prisma.EmailEventWhereInput = {};
  if (f.from || f.to) {
    const dr: { gte?: Date; lte?: Date } = {};
    if (f.from) dr.gte = f.from;
    if (f.to) dr.lte = f.to;
    w.created_at = dr;
  }
  if (f.campaign_id) w.campaign_id = f.campaign_id;
  return w;
}

function buildDraftWhere(f: TimeFilter): Prisma.DraftWhereInput {
  const w: Prisma.DraftWhereInput = {};
  if (f.from || f.to) {
    const dr: { gte?: Date; lte?: Date } = {};
    if (f.from) dr.gte = f.from;
    if (f.to) dr.lte = f.to;
    w.created_at = dr;
  }
  if (f.campaign_id) w.campaign_id = f.campaign_id;
  return w;
}

function buildLeadCampaignWhere(campaign_id?: string): Prisma.LeadWhereInput {
  if (!campaign_id) return {};
  return { campaign_leads: { some: { campaign_id } } };
}

function computeReplyRate(uniqueRepliers: number, leadsWithSent: number): number {
  if (leadsWithSent === 0) return 0;
  // Cap at 1.0: inbox replies can be matched to leads that have no tracked sent event,
  // which would produce a rate > 1 on inconsistent data.
  return Math.min(1, Math.round((uniqueRepliers / leadsWithSent) * 10000) / 10000);
}

// ─────────────────────────────────────────────────────────────────────────────
// Overview
// ─────────────────────────────────────────────────────────────────────────────

export async function getOverview(filter: TimeFilter): Promise<OverviewMetrics> {
  const evWhere = buildEventWhere(filter);
  const drWhere = buildDraftWhere(filter);
  const lcWhere = buildLeadCampaignWhere(filter.campaign_id);

  const [leadCounts, eventCounts, draftCounts] = await Promise.all([
    Promise.all([
      prisma.lead.count({ where: lcWhere }),
      prisma.lead.count({ where: { ...lcWhere, status: { notIn: TERMINAL_STATUSES } } }),
      prisma.lead.count({ where: { ...lcWhere, status: 'Interested' } }),
      prisma.lead.count({ where: { ...lcWhere, status: 'Clarifying' } }),
      prisma.lead.count({ where: { ...lcWhere, status: 'Soft Opportunity' } }),
      prisma.lead.count({ where: { ...lcWhere, status: 'Meeting Scheduling' } }),
      prisma.lead.count({ where: { ...lcWhere, status: 'Meeting Scheduled' } }),
      prisma.lead.count({ where: { ...lcWhere, status: 'RFP Requested' } }),
      prisma.lead.count({ where: { ...lcWhere, status: 'Not Interested' } }),
      prisma.lead.count({ where: { ...lcWhere, email_suppressed: true } }),
      prisma.lead.count({ where: { ...lcWhere, lead_temperature: 'hot' } }),
      prisma.lead.count({ where: { ...lcWhere, lead_temperature: 'warm' } }),
      prisma.lead.count({ where: { ...lcWhere, lead_temperature: 'cold' } }),
    ]),
    Promise.all([
      prisma.emailEvent.count({ where: { ...evWhere, event_type: 'sent' } }),
      prisma.emailEvent.count({ where: { ...evWhere, event_type: 'bounce' } }),
      prisma.emailEvent.count({ where: { ...evWhere, classification_status: 'needs_review' } }),
    ]),
    Promise.all([
      prisma.draft.count({ where: { ...drWhere, status: 'pending' } }),
      prisma.draft.count({ where: { ...drWhere, status: 'approved' } }),
      prisma.draft.count({ where: { ...drWhere, status: 'failed' } }),
    ]),
  ]);

  const [uniqueRepliersRows, sentLeadsRows] = await Promise.all([
    prisma.emailEvent.groupBy({
      by: ['lead_id'],
      where: { ...evWhere, event_type: 'reply', lead_id: { not: null }, campaign_id: { not: null } },
    }),
    prisma.emailEvent.groupBy({
      by: ['lead_id'],
      where: { ...evWhere, event_type: 'sent', lead_id: { not: null } },
    }),
  ]);

  const [
    total_leads, active_leads, interested, clarifying, soft_opportunities,
    meetings_scheduling, meetings_scheduled, rfp_requested, not_interested,
    suppressed_count, hot_leads, warm_leads, cold_leads,
  ] = leadCounts;

  const [emails_sent, bounce_count, pending_review] = eventCounts;
  const [pending_drafts, approved_drafts, failed_drafts] = draftCounts;

  const unique_repliers = uniqueRepliersRows.length;
  const leads_with_sent = sentLeadsRows.length;
  const replies = unique_repliers;

  return {
    total_leads,
    active_leads,
    emails_sent,
    replies,
    unique_repliers,
    reply_rate: computeReplyRate(unique_repliers, leads_with_sent),
    interested,
    clarifying,
    soft_opportunities,
    meetings_scheduling,
    meetings_scheduled,
    rfp_requested,
    not_interested,
    bounce_count,
    suppressed_count,
    hot_leads,
    warm_leads,
    cold_leads,
    pending_review,
    pending_drafts,
    approved_drafts,
    failed_drafts,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Campaign metrics
// ─────────────────────────────────────────────────────────────────────────────

export async function getCampaignMetrics(filter: TimeFilter): Promise<CampaignMetric[]> {
  const campaigns = await prisma.campaign.findMany({
    where: filter.campaign_id ? { id: filter.campaign_id } : undefined,
    select: { id: true, name: true, status: true },
    orderBy: { created_at: 'desc' },
  });

  return Promise.all(
    campaigns.map(async (c) => {
      // Build date range once per campaign iteration
      const dateRange: { gte?: Date; lte?: Date } | undefined =
        filter.from || filter.to
          ? { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) }
          : undefined;

      const evWhere: Prisma.EmailEventWhereInput = { campaign_id: c.id };
      if (dateRange) evWhere.created_at = dateRange;

      const drWhere: Prisma.DraftWhereInput = { campaign_id: c.id };
      if (dateRange) drWhere.created_at = dateRange;

      const campaignLeadScope: Prisma.LeadWhereInput = {
        campaign_leads: { some: { campaign_id: c.id } },
      };

      const [counts, uniqueRepliersRows, sentLeadsRows] = await Promise.all([
        Promise.all([
          prisma.campaignLead.count({ where: { campaign_id: c.id } }),
          prisma.emailEvent.count({ where: { ...evWhere, event_type: 'sent' } }),
          prisma.emailEvent.count({ where: { ...evWhere, event_type: 'bounce' } }),
          prisma.lead.count({ where: { ...campaignLeadScope, email_suppressed: true } }),
          prisma.draft.count({ where: { ...drWhere, status: 'pending' } }),
          prisma.draft.count({ where: { ...drWhere, status: 'failed' } }),
          prisma.lead.count({ where: { ...campaignLeadScope, status: 'Interested' } }),
          prisma.lead.count({ where: { ...campaignLeadScope, status: 'Meeting Scheduled' } }),
          prisma.lead.count({ where: { ...campaignLeadScope, status: 'RFP Requested' } }),
        ]),
        prisma.emailEvent.groupBy({
          by: ['lead_id'],
          where: { ...evWhere, event_type: 'reply', lead_id: { not: null } },
        }),
        prisma.emailEvent.groupBy({
          by: ['lead_id'],
          where: { ...evWhere, event_type: 'sent', lead_id: { not: null } },
        }),
      ]);

      const [
        leads_total, emails_sent, bounce_count, suppressed_count,
        pending_drafts, failed_drafts, interested, meetings_scheduled, rfp_requested,
      ] = counts;

      const unique_repliers = uniqueRepliersRows.length;
      const leads_with_sent = sentLeadsRows.length;

      return {
        campaign_id: c.id,
        campaign_name: c.name,
        campaign_status: c.status,
        leads_total,
        emails_sent,
        unique_repliers,
        reply_rate: computeReplyRate(unique_repliers, leads_with_sent),
        interested,
        meetings_scheduled,
        rfp_requested,
        bounce_count,
        suppressed_count,
        pending_drafts,
        failed_drafts,
      };
    })
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Funnel — lead counts by status stage
// Date range is not applied here: lead status is a current snapshot, not time-series.
// Campaign scope is applied when campaign_id is provided.
// ─────────────────────────────────────────────────────────────────────────────

export async function getFunnel(filter: TimeFilter): Promise<FunnelStage[]> {
  const campaignScope = buildLeadCampaignWhere(filter.campaign_id);

  const [total, counts] = await Promise.all([
    prisma.lead.count({ where: campaignScope }),
    Promise.all(
      FUNNEL_STATUSES.map((status) =>
        prisma.lead.count({ where: { ...campaignScope, status } })
      )
    ),
  ]);

  return FUNNEL_STATUSES.map((status, i) => ({
    status,
    count: counts[i],
    percentage_of_total: total > 0 ? Math.round((counts[i] / total) * 10000) / 100 : 0,
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Review queue — current pending backlog, no time/campaign filtering
// ─────────────────────────────────────────────────────────────────────────────

export async function getReviewQueue(): Promise<ReviewQueue> {
  const [
    pending_classification_review,
    pending_reply_drafts,
    failed_classifications,
    failed_drafts,
    unmatched_inbox_events,
  ] = await Promise.all([
    prisma.emailEvent.count({ where: { classification_status: 'needs_review' } }),
    prisma.draft.count({ where: { status: 'pending', draft_type: 'reply' } }),
    prisma.emailEvent.count({ where: { classification_status: 'failed' } }),
    prisma.draft.count({ where: { status: 'failed' } }),
    prisma.emailEvent.count({ where: { event_type: 'reply', lead_id: null } }),
  ]);

  return {
    pending_classification_review,
    pending_reply_drafts,
    failed_classifications,
    failed_drafts,
    unmatched_inbox_events,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Activity feed — merged and sorted items from EmailEvent and Draft tables
// ─────────────────────────────────────────────────────────────────────────────

export async function getActivityFeed(
  limit: number,
  filter: TimeFilter
): Promise<ActivityItem[]> {
  const evWhere = buildEventWhere(filter);
  const drWhere = buildDraftWhere(filter);

  const [sentReplyEvents, classifiedEvents, drafts] = await Promise.all([
    prisma.emailEvent.findMany({
      where: { ...evWhere, event_type: { in: ['sent', 'reply'] } },
      select: {
        id: true,
        event_type: true,
        lead_id: true,
        campaign_id: true,
        subject: true,
        created_at: true,
      },
      orderBy: { created_at: 'desc' },
      take: limit,
    }),
    prisma.emailEvent.findMany({
      where: {
        ...evWhere,
        classification_status: 'classified',
        classified_at: { not: null },
      },
      select: {
        id: true,
        lead_id: true,
        campaign_id: true,
        ai_classification: true,
        classification_reason: true,
        classified_at: true,
      },
      orderBy: { classified_at: 'desc' },
      take: limit,
    }),
    prisma.draft.findMany({
      where: drWhere,
      select: {
        id: true,
        lead_id: true,
        campaign_id: true,
        subject: true,
        status: true,
        created_at: true,
      },
      orderBy: { created_at: 'desc' },
      take: limit,
    }),
  ]);

  const items: ActivityItem[] = [];

  for (const e of sentReplyEvents) {
    items.push({
      type: e.event_type === 'sent' ? 'email_sent' : 'reply_received',
      lead_id: e.lead_id,
      campaign_id: e.campaign_id,
      title: e.event_type === 'sent' ? 'Email sent' : 'Reply received',
      description: e.subject ?? '',
      created_at: e.created_at.toISOString(),
    });
  }

  for (const e of classifiedEvents) {
    if (!e.classified_at) continue;
    items.push({
      type: 'classified',
      lead_id: e.lead_id,
      campaign_id: e.campaign_id,
      title: `Classified as ${e.ai_classification ?? 'unknown'}`,
      description: e.classification_reason ?? e.ai_classification ?? '',
      created_at: e.classified_at.toISOString(),
    });
  }

  for (const d of drafts) {
    items.push({
      type: d.status === 'failed' ? 'draft_failed' : 'draft_created',
      lead_id: d.lead_id,
      campaign_id: d.campaign_id,
      title: d.status === 'failed' ? 'Draft failed' : 'Draft created',
      description: d.subject,
      created_at: d.created_at.toISOString(),
    });
  }

  items.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  return items.slice(0, limit);
}
