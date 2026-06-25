// ─── Templates ───────────────────────────────────────────────────────────────

export interface Template {
  id: string;
  name: string;
  subject: string;
  body: string;
  variables: string[];
  created_at: string;
  updated_at: string;
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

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

// ─── Leads ───────────────────────────────────────────────────────────────────

export interface Lead {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  company: string;
  role: string | null;
  status: string;
  email_suppressed: boolean;
  email_suppressed_reason: string | null;
  ooo_followup_at: string | null;
  lead_score: number;
  lead_temperature: string;
  created_at: string;
  updated_at: string;
}

// ─── Campaigns ───────────────────────────────────────────────────────────────

export interface Campaign {
  id: string;
  name: string;
  status: string;
  daily_limit: number;
  send_window_start: string;
  send_window_end: string;
  timezone: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  steps: CampaignStep[];
}

export interface CampaignStep {
  id: string;
  campaign_id: string;
  step_number: number;
  template_id: string;
  delay_days: number;
  created_at: string;
  updated_at: string;
}

// ─── Drafts ──────────────────────────────────────────────────────────────────

export interface Draft {
  id: string;
  lead_id: string;
  campaign_id: string | null;
  campaign_step_id: string | null;
  source_event_id: string | null;
  subject: string;
  body: string;
  status: 'pending' | 'approved' | 'sending' | 'sent' | 'failed' | 'cancelled';
  draft_type: 'campaign' | 'reply';
  scheduled_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
  playbook_case_id: string | null;
  playbook_case: { id: string; title: string } | null;
  lead?: Lead;
  campaign?: { id: string; name: string } | null;
  campaign_step?: { id: string; step_number: number } | null;
}

export interface SequenceQueueDraft {
  id: string;
  lead_id: string;
  subject: string;
  status: string;
  scheduled_at: string | null;
  created_at: string;
  step_number: number;
  lead: Pick<Lead, 'id' | 'first_name' | 'last_name' | 'email' | 'company'>;
}

// ─── Inbox / Email Events ────────────────────────────────────────────────────

export type EventType = 'sent' | 'reply' | 'bounce' | 'out_of_office';
export type ClassificationStatus = 'pending' | 'classified' | 'needs_review' | 'failed' | null;

export interface EmailEvent {
  id: string;
  event_type: EventType;
  lead_id: string | null;
  campaign_id: string | null;
  subject: string | null;
  body_text: string | null;
  from_email: string | null;
  to_email: string | null;
  internet_message_id: string | null;
  conversation_id: string | null;
  ai_classification: string | null;
  ai_confidence: number | null;
  classification_status: ClassificationStatus;
  classification_reason: string | null;
  classified_at: string | null;
  created_at: string;
  updated_at: string;
  lead?: Pick<Lead, 'id' | 'first_name' | 'last_name' | 'email'> | null;
  reply_draft?: Draft | null;
}

// ─── Health ──────────────────────────────────────────────────────────────────

export interface HealthResponse {
  status: string;
  env: string;
  ts: string;
}

// ─── Reply Playbook ───────────────────────────────────────────────────────────

export type PlaybookStatus = 'draft' | 'approved' | 'archived';
export type ReviewItemStatus = 'new' | 'in_review' | 'converted' | 'ignored';

export interface ReplyPlaybookReviewItem {
  id: string;
  event_id: string;
  lead_id: string | null;
  classification: string | null;
  interest_level: string | null;
  body_text: string | null;
  match_score: number | null;
  match_reason: string | null;
  status: ReviewItemStatus;
  converted_case_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReplyPlaybookCase {
  id: string;
  title: string;
  classification: string;
  scenario_summary: string;
  inbound_example: string | null;
  guidance: string;
  reply_example: string | null;
  tone: string | null;
  intent: string | null;
  must_include: string[];
  must_avoid: string[];
  source: string;
  status: PlaybookStatus;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}
