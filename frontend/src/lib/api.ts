import type {
  Template,
  OverviewMetrics,
  CampaignMetric,
  FunnelStage,
  ReviewQueue,
  ActivityItem,
  Lead,
  Campaign,
  Draft,
  SequenceQueueDraft,
  EmailEvent,
  HealthResponse,
  ReplyPlaybookCase,
  ReplyPlaybookReviewItem,
} from './types';

const BASE = (import.meta.env.VITE_API_BASE_URL as string) ?? '';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }
  return res.json() as Promise<T>;
}

function qs(params?: Record<string, string | number | undefined>): string {
  if (!params) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

// ─── Templates ───────────────────────────────────────────────────────────────

export const templates = {
  list: () => request<Template[]>('/api/templates'),
  get: (id: string) => request<Template>(`/api/templates/${id}`),
  create: (body: { name: string; subject: string; body: string }) =>
    request<Template>('/api/templates', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (id: string, body: Partial<{ name: string; subject: string; body: string }>) =>
    request<Template>(`/api/templates/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
};

// ─── Dashboard ───────────────────────────────────────────────────────────────

export const dashboard = {
  overview: (params?: { campaign_id?: string }) =>
    request<OverviewMetrics>(`/api/dashboard/overview${qs(params)}`),
  campaigns: (params?: { campaign_id?: string }) =>
    request<CampaignMetric[]>(`/api/dashboard/campaigns${qs(params)}`),
  funnel: (params?: { campaign_id?: string }) =>
    request<FunnelStage[]>(`/api/dashboard/funnel${qs(params)}`),
  review: () => request<ReviewQueue>('/api/dashboard/review'),
  activity: (limit = 50) =>
    request<ActivityItem[]>(`/api/dashboard/activity${qs({ limit })}`),
};

// ─── Leads ───────────────────────────────────────────────────────────────────

export const leads = {
  list: (params?: Record<string, string>) =>
    request<Lead[]>(`/api/leads${qs(params)}`),
  get: (id: string) => request<Lead>(`/api/leads/${id}`),
  create: (body: {
    first_name: string;
    last_name?: string;
    email: string;
    company: string;
    role?: string;
  }) => request<Lead>('/api/leads', { method: 'POST', body: JSON.stringify(body) }),
  bulkCreate: (
    items: Array<{
      first_name: string;
      last_name?: string;
      email: string;
      company: string;
      role?: string;
    }>
  ) =>
    request<{ created: number; skipped: number; errors: { email: string; reason: string }[] }>(
      '/api/leads/bulk',
      { method: 'POST', body: JSON.stringify(items) }
    ),
  update: (id: string, body: Partial<{ status: string; email_suppressed: boolean; email_suppressed_reason: string | null; first_name: string; last_name: string | null; company: string; role: string | null; lead_temperature: 'cold' | 'warm' | 'hot' }>) =>
    request<Lead>(`/api/leads/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  delete: (id: string) => request<{ deleted: boolean }>(`/api/leads/${id}`, { method: 'DELETE' }),
  score: (id: string) => request<unknown>(`/api/leads/${id}/score`),
  recalculateScore: (id: string) =>
    request<unknown>(`/api/leads/${id}/recalculate-score`, { method: 'POST' }),
};

// ─── Campaigns ───────────────────────────────────────────────────────────────

export const campaigns = {
  list: (params?: Record<string, string>) =>
    request<Campaign[]>(`/api/campaigns${qs(params)}`),
  get: (id: string) => request<Campaign>(`/api/campaigns/${id}`),
  create: (body: {
    name: string;
    daily_limit: number;
    send_window_start: string;
    send_window_end: string;
    timezone: string;
  }) => request<Campaign>('/api/campaigns', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: Record<string, unknown>) =>
    request<Campaign>(`/api/campaigns/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  addStep: (
    campaignId: string,
    body: { step_number: number; template_id: string; delay_days: number }
  ) =>
    request<unknown>(`/api/campaigns/${campaignId}/steps`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getLeads: (campaignId: string) =>
    request<unknown[]>(`/api/campaigns/${campaignId}/leads`),
  attachLeads: (campaignId: string, lead_ids: string[]) =>
    request<unknown>(`/api/campaigns/${campaignId}/leads`, {
      method: 'POST',
      body: JSON.stringify({ lead_ids }),
    }),
  sequenceQueue: (campaignId: string) =>
    request<SequenceQueueDraft[]>(`/api/campaigns/${campaignId}/sequence-queue`),
};

// ─── Drafts ──────────────────────────────────────────────────────────────────

export const drafts = {
  list: (params?: Record<string, string>) =>
    request<Draft[]>(`/api/drafts${qs(params)}`),
  get: (id: string) => request<Draft>(`/api/drafts/${id}`),
  approve: (id: string) =>
    request<Draft>(`/api/drafts/${id}/approve`, { method: 'POST' }),
  send: (id: string) =>
    request<Draft>(`/api/drafts/${id}/send`, { method: 'POST' }),
  sendAll: () =>
    request<{ sent: number; failed: number; total: number }>('/api/drafts/send-all', { method: 'POST' }),
  cancel: (id: string) =>
    request<Draft>(`/api/drafts/${id}/cancel`, { method: 'POST' }),
  update: (id: string, body: { subject?: string; body?: string; playbook_case_id?: string | null }) =>
    request<Draft>(`/api/drafts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  regenerate: (id: string) =>
    request<Draft>(`/api/drafts/${id}/regenerate`, { method: 'POST' }),
};

// ─── Inbox ───────────────────────────────────────────────────────────────────

export const inbox = {
  events: (params?: Record<string, string>) =>
    request<EmailEvent[]>(`/api/inbox/events${qs(params)}`),
  sync: () => request<unknown>('/api/inbox/sync', { method: 'POST' }),
  checkpoint: () => request<unknown>('/api/inbox/checkpoint'),
  reset: () => request<{ ok: boolean; reset_at: string }>('/api/inbox/reset', { method: 'DELETE' }),
};

// ─── Replies / Review ────────────────────────────────────────────────────────

export const replies = {
  pendingReview: (params?: Record<string, string>) =>
    request<EmailEvent[]>(`/api/replies/pending-review${qs(params)}`),
  approveClassification: (eventId: string) =>
    request<unknown>(`/api/replies/${eventId}/approve-classification`, {
      method: 'POST',
    }),
  rejectClassification: (eventId: string) =>
    request<unknown>(`/api/replies/${eventId}/reject-classification`, {
      method: 'POST',
    }),
  reclassify: (eventId: string, classification: string) =>
    request<EmailEvent>(`/api/replies/${eventId}/classification`, {
      method: 'PATCH',
      body: JSON.stringify({ classification }),
    }),
  classifyPending: () =>
    request<unknown>('/api/replies/classify-pending', { method: 'POST' }),
  generateDrafts: () =>
    request<unknown>('/api/replies/generate-drafts', { method: 'POST' }),
  generateDraft: (eventId: string) =>
    request<unknown>(`/api/replies/${eventId}/generate-draft`, { method: 'POST' }),
};

// ─── Decision ────────────────────────────────────────────────────────────────

export const decision = {
  run: () => request<unknown>('/api/decision/run', { method: 'POST' }),
};

// ─── Scoring ─────────────────────────────────────────────────────────────────

export const scoring = {
  recalculateAll: () =>
    request<unknown>('/api/scoring/recalculate-all', { method: 'POST' }),
};

// ─── Health ──────────────────────────────────────────────────────────────────

export const health = {
  check: () => request<HealthResponse>('/health'),
};

// ─── Scheduler ───────────────────────────────────────────────────────────────

export const scheduler = {
  run: () => request<unknown>('/api/scheduler/run', { method: 'POST' }),
};

// ─── Reply Playbook ───────────────────────────────────────────────────────────

export interface PlaybookCaseInput {
  title: string;
  classification: string;
  scenario_summary: string;
  inbound_example?: string;
  guidance: string;
  reply_example?: string;
  tone?: string;
  intent?: string;
  must_include?: string[];
  must_avoid?: string[];
}

export interface ConvertReviewItemInput {
  title: string;
  scenario_summary: string;
  guidance: string;
  inbound_example?: string;
  reply_example?: string;
  tone?: string;
  intent?: string;
  must_include?: string[];
  must_avoid?: string[];
  status?: 'draft' | 'approved';
}

export const playbook = {
  list: (params?: { status?: string; classification?: string }) =>
    request<ReplyPlaybookCase[]>(`/api/playbook/cases${qs(params)}`),
  get: (id: string) =>
    request<ReplyPlaybookCase>(`/api/playbook/cases/${id}`),
  create: (body: PlaybookCaseInput) =>
    request<ReplyPlaybookCase>('/api/playbook/cases', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (id: string, body: Partial<PlaybookCaseInput>) =>
    request<ReplyPlaybookCase>(`/api/playbook/cases/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  delete: (id: string) =>
    request<{ deleted: boolean }>(`/api/playbook/cases/${id}`, { method: 'DELETE' }),
  approve: (id: string) =>
    request<ReplyPlaybookCase>(`/api/playbook/cases/${id}/approve`, { method: 'POST' }),
  archive: (id: string) =>
    request<ReplyPlaybookCase>(`/api/playbook/cases/${id}/archive`, { method: 'POST' }),
  listReviewItems: (params?: { status?: string; classification?: string }) =>
    request<ReplyPlaybookReviewItem[]>(`/api/playbook/review-items${qs(params)}`),
  getReviewItem: (id: string) =>
    request<ReplyPlaybookReviewItem>(`/api/playbook/review-items/${id}`),
  markReviewItemInReview: (id: string) =>
    request<ReplyPlaybookReviewItem>(`/api/playbook/review-items/${id}/in-review`, { method: 'POST' }),
  ignoreReviewItem: (id: string) =>
    request<ReplyPlaybookReviewItem>(`/api/playbook/review-items/${id}/ignore`, { method: 'POST' }),
  convertReviewItem: (id: string, body: ConvertReviewItemInput) =>
    request<ReplyPlaybookCase>(`/api/playbook/review-items/${id}/convert`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
