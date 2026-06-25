import type { ReplyPlaybookCase, ReplyPlaybookReviewItem } from '@prisma/client';
import { prisma } from '../db';
import { logger } from '../logger';

// ─────────────────────────────────────────────────────────────────────────────
// Rule array helpers
// must_include / must_avoid are stored as JSON arrays in the DB String? column.
// Existing rows that contain plain newline-delimited text are handled by the
// fallback branch in parseRules — fully backward-compatible.
// ─────────────────────────────────────────────────────────────────────────────

export function parseRules(text: string | null | undefined): string[] {
  if (!text) return [];
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
      }
    } catch {
      // fall through to newline split
    }
  }
  return trimmed.split('\n').map(l => l.trim()).filter(Boolean);
}

function serializeRules(rules: string[] | undefined): string | undefined {
  if (!rules || rules.length === 0) return undefined;
  const filtered = rules.map(r => r.trim()).filter(Boolean);
  return filtered.length > 0 ? JSON.stringify(filtered) : undefined;
}

export interface CreateCaseData {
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

export type UpdateCaseData = Partial<CreateCaseData>;

export interface CaseFilters {
  status?: string;
  classification?: string;
}

export function listCases(filters?: CaseFilters) {
  return prisma.replyPlaybookCase.findMany({
    where: {
      ...(filters?.status ? { status: filters.status } : {}),
      ...(filters?.classification ? { classification: filters.classification } : {}),
    },
    orderBy: { created_at: 'desc' },
  });
}

export function getCase(id: string) {
  return prisma.replyPlaybookCase.findUnique({ where: { id } });
}

export function createCase(data: CreateCaseData) {
  const { must_include, must_avoid, reply_example, ...rest } = data;
  return prisma.replyPlaybookCase.create({
    data: {
      ...rest,
      reply_example: reply_example ?? null,
      must_include:  serializeRules(must_include),
      must_avoid:    serializeRules(must_avoid),
    },
  });
}

export function updateCase(id: string, data: UpdateCaseData) {
  const { must_include, must_avoid, reply_example, ...rest } = data;
  return prisma.replyPlaybookCase.update({
    where: { id },
    data: {
      ...rest,
      ...(reply_example !== undefined ? { reply_example: reply_example || null } : {}),
      ...(must_include  !== undefined ? { must_include:  serializeRules(must_include) } : {}),
      ...(must_avoid    !== undefined ? { must_avoid:    serializeRules(must_avoid)   } : {}),
    },
  });
}

export function deleteCase(id: string) {
  return prisma.replyPlaybookCase.delete({ where: { id } });
}

export function approveCase(id: string) {
  return prisma.replyPlaybookCase.update({
    where: { id },
    data: { status: 'approved', approved_at: new Date() },
  });
}

export function archiveCase(id: string) {
  return prisma.replyPlaybookCase.update({
    where: { id },
    data: { status: 'archived' },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 2: read-only playbook matching
// ─────────────────────────────────────────────────────────────────────────────

export interface MatchInput {
  classification: string | null;
  interestLevel: string | null;
  bodyText: string | null;
}

export interface MatchResult {
  case: ReplyPlaybookCase | null;
  score: number;
  reason: string;
}

// Jaccard similarity over 4+ letter words — deterministic, no embeddings.
function computeKeywordOverlap(text1: string, text2: string): number {
  if (!text1.trim() || !text2.trim()) return 0;
  const extract = (s: string): Set<string> =>
    new Set((s.toLowerCase().match(/\b[a-z]{4,}\b/g) ?? []));
  const set1 = extract(text1);
  const set2 = extract(text2);
  if (set1.size === 0 || set2.size === 0) return 0;
  let overlap = 0;
  for (const w of set1) {
    if (set2.has(w)) overlap++;
  }
  const union = set1.size + set2.size - overlap;
  return union === 0 ? 0 : overlap / union;
}

export async function findMatchingCase(input: MatchInput): Promise<MatchResult> {
  const { classification, interestLevel, bodyText } = input;

  const approved = await prisma.replyPlaybookCase.findMany({
    where: { status: 'approved' },
  });

  if (approved.length === 0) {
    return { case: null, score: 0, reason: 'no approved playbook cases exist' };
  }

  // 1. Filter by classification: exact match OR "any" wildcard.
  const byClassification = approved.filter(
    c => c.classification === 'any' || c.classification === classification,
  );

  if (byClassification.length === 0) {
    return {
      case: null,
      score: 0,
      reason: `no approved cases match classification "${classification ?? 'null'}"`,
    };
  }

  // 2. Filter by interest_level: null/empty on the case = wildcard; otherwise exact match.
  const candidates = byClassification.filter(c => {
    if (!c.interest_level) return true;           // case is a wildcard
    return c.interest_level === interestLevel;     // must match input
  });

  if (candidates.length === 0) {
    return {
      case: null,
      score: 0,
      reason: `no approved cases match classification "${classification ?? 'null'}" + interest_level "${interestLevel ?? 'null'}"`,
    };
  }

  // 3. Score remaining candidates by keyword overlap with the inbound body.
  const scored = candidates.map(c => {
    const caseText = [c.scenario_summary, c.inbound_example, c.guidance]
      .filter(Boolean)
      .join(' ');
    return { case: c, score: computeKeywordOverlap(bodyText ?? '', caseText) };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]!;

  const SCORE_THRESHOLD = 0.2;
  if (best.score < SCORE_THRESHOLD) {
    return {
      case: null,
      score: best.score,
      reason: `best keyword overlap score ${best.score.toFixed(2)} is below threshold ${SCORE_THRESHOLD}`,
    };
  }

  return {
    case: best.case,
    score: best.score,
    reason: `matched case "${best.case.title}" (classification=${best.case.classification}, score=${best.score.toFixed(2)})`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Review Items — unmatched inbound events queued for human review
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateReviewItemInput {
  event_id: string;
  lead_id?: string | null;
  classification?: string | null;
  interest_level?: string | null;
  body_text?: string | null;
  match_score?: number | null;
  match_reason?: string | null;
}

export interface ReviewItemFilters {
  status?: string;
  classification?: string;
}

export function listReviewItems(filters?: ReviewItemFilters): Promise<ReplyPlaybookReviewItem[]> {
  return prisma.replyPlaybookReviewItem.findMany({
    where: {
      ...(filters?.status ? { status: filters.status } : {}),
      ...(filters?.classification ? { classification: filters.classification } : {}),
    },
    orderBy: { created_at: 'desc' },
  });
}

export function getReviewItem(id: string): Promise<ReplyPlaybookReviewItem | null> {
  return prisma.replyPlaybookReviewItem.findUnique({ where: { id } });
}

export async function createReviewItemIfNotExists(input: CreateReviewItemInput): Promise<void> {
  await prisma.replyPlaybookReviewItem.upsert({
    where: { event_id: input.event_id },
    update: {},
    create: {
      event_id: input.event_id,
      lead_id: input.lead_id ?? null,
      classification: input.classification ?? null,
      interest_level: input.interest_level ?? null,
      body_text: input.body_text ?? null,
      match_score: input.match_score ?? null,
      match_reason: input.match_reason ?? null,
    },
  });
  logger.info('[PLAYBOOK] Review item upserted', { event_id: input.event_id });
}

export function markReviewItemInReview(id: string): Promise<ReplyPlaybookReviewItem> {
  return prisma.replyPlaybookReviewItem.update({
    where: { id },
    data: { status: 'in_review' },
  });
}

export function ignoreReviewItem(id: string): Promise<ReplyPlaybookReviewItem> {
  return prisma.replyPlaybookReviewItem.update({
    where: { id },
    data: { status: 'ignored' },
  });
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

export async function convertReviewItemToCase(
  id: string,
  data: ConvertReviewItemInput,
): Promise<ReplyPlaybookCase> {
  const item = await prisma.replyPlaybookReviewItem.findUniqueOrThrow({ where: { id } });
  const caseStatus = data.status ?? 'draft';

  const newCase = await prisma.replyPlaybookCase.create({
    data: {
      title: data.title,
      classification: item.classification ?? 'unknown',
      scenario_summary: data.scenario_summary,
      inbound_example: data.inbound_example ?? item.body_text ?? undefined,
      guidance: data.guidance,
      reply_example: data.reply_example ?? null,
      tone: data.tone ?? undefined,
      intent: data.intent ?? undefined,
      must_include: serializeRules(data.must_include),
      must_avoid:   serializeRules(data.must_avoid),
      source: 'needs_playbook',
      status: caseStatus,
      ...(caseStatus === 'approved' ? { approved_at: new Date() } : {}),
    },
  });

  await prisma.replyPlaybookReviewItem.update({
    where: { id },
    data: { status: 'converted', converted_case_id: newCase.id },
  });

  return newCase;
}
