// AI reply generation service — Phase 4
// Generates reply drafts for classified inbound EmailEvents.
// Entry points: generateReplyForEvent(), generateReplyDrafts()

import OpenAI from 'openai';
import { prisma } from '../db';
import { logger } from '../logger';
import { config } from '../config';
import { getSetting } from './settings.service';
import { getSkill } from './skills.service';
import type { ReplyPlaybookCase } from '@prisma/client';
import { findMatchingCase, createReviewItemIfNotExists, parseRules } from './playbook.service';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type Temperature = 'cold' | 'warm' | 'hot';
type ToneMode   = 'soft' | 'balanced' | 'direct';
type Goal       = 'build_trust' | 'answer' | 'push_meeting' | 'close';

export interface GenerateResult {
  status: 'generated' | 'skipped' | 'error';
  reason?: string;
  draftId?: string;
}

export interface GenerateBatchStats {
  generated: number;
  skipped: number;
  errors: number;
  details: Array<{ event_id: string; status: GenerateResult['status']; reason?: string }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const NO_REPLY_CLASSIFICATIONS = new Set([
  'out_of_office',
  'bounce',
  'unsubscribe',
  'unknown',
]);

// Lead statuses where a reply draft must never be generated (lead is unreachable or opted out).
// NOTE: This is intentionally narrower than TERMINAL_LEAD_STATUSES used for campaign sends.
// Engaged statuses (Interested, Clarifying, Soft Opportunity, etc.) are set BY the classifier
// just before draft generation — blocking on them would prevent every reply draft.
const REPLY_BLOCKED_LEAD_STATUSES = new Set([
  'Bounce',
  'Do Not Contact',
  'Closed Won',
]);

const RESPONSE_GOAL: Record<string, Goal> = {
  interested:       'push_meeting',
  clarifying:       'answer',
  soft_opportunity: 'build_trust',
  meeting_intent:   'push_meeting',
  not_interested:   'close',
};

// Matches messages that are only a polite acknowledgment and need no reply.
const ACKNOWLEDGMENT_ONLY_RE =
  /^(thanks|thank you|ok|okay|got it|noted|sounds good|sure|great|perfect|appreciate it|will do|cheers)[.!,\s]*$/i;

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI client (lazy init)
// ─────────────────────────────────────────────────────────────────────────────

let _openai: OpenAI | null = null;
let _openaiKey: string | undefined;

function getOpenAIClient(): OpenAI {
  const apiKey = getSetting('openai_api_key') ?? config.openaiApiKey;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is not configured — reply generation is unavailable');
  }
  if (!_openai || _openaiKey !== apiKey) {
    _openai = new OpenAI({ apiKey });
    _openaiKey = apiKey;
  }
  return _openai;
}

export function isReplyGenerationConfigured(): boolean {
  return Boolean(getSetting('openai_api_key') ?? config.openaiApiKey);
}

// ─────────────────────────────────────────────────────────────────────────────
// Derived signals (pure, no DB access)
// ─────────────────────────────────────────────────────────────────────────────

export function deriveTemperature(
  classification: string,
  interestLevel: string | null
): Temperature {
  if (classification === 'meeting_intent' || classification === 'rfp_requested') return 'hot';
  if (interestLevel === 'high') return 'hot';
  if (interestLevel === 'medium') return 'warm';
  if (classification === 'interested' || classification === 'clarifying') return 'warm';
  return 'cold';
}

export function deriveToneMode(temperature: Temperature): ToneMode {
  const map: Record<Temperature, ToneMode> = { cold: 'soft', warm: 'balanced', hot: 'direct' };
  return map[temperature];
}

// Returns { ok: false, reason } when the body doesn't warrant a reply.
export function shouldReply(bodyText: string | null): { ok: boolean; reason?: string } {
  const text = (bodyText ?? '').trim();
  if (!text) return { ok: false, reason: 'message body is empty' };

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount < 5) return { ok: false, reason: `message too short (${wordCount} words, minimum 5)` };

  if (ACKNOWLEDGMENT_ONLY_RE.test(text)) {
    return { ok: false, reason: 'message is only an acknowledgment — no reply needed' };
  }

  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// Strategy instructions per classification (temperature-aware)
// ─────────────────────────────────────────────────────────────────────────────

function getStrategyInstructions(
  classification: string,
  temperature: Temperature,
  schedulingLink: string | undefined
): string {
  switch (classification) {
    case 'interested':
      if (temperature === 'hot') {
        return (
          'The prospect is highly interested. Make a clear, direct call-to-action to schedule a meeting. ' +
          'Suggest a specific next step immediately.'
        );
      }
      if (temperature === 'warm') {
        return (
          'The prospect expressed interest. Gently suggest a quick call as the next step. ' +
          'Keep it low-pressure — one concrete suggestion is enough.'
        );
      }
      // cold
      return (
        'The prospect may be interested but has not committed. ' +
        'Acknowledge their reply warmly and leave the door open — do not push for a meeting yet.'
      );

    case 'clarifying':
      if (temperature === 'hot') {
        return (
          'The prospect asked a clarifying question and is clearly engaged. ' +
          'Answer it directly, then make a confident invitation to talk.'
        );
      }
      // warm / cold
      return (
        'The prospect asked a clarifying question. Answer it briefly and accurately, ' +
        'then close with a light call-to-action (e.g., "Happy to walk through it on a quick call").'
      );

    case 'soft_opportunity':
      return (
        'The prospect is not ready right now but open to future contact. ' +
        'Acknowledge their situation, keep the tone warm and low-pressure, ' +
        'and suggest reconnecting in a few weeks without any ask.'
      );

    case 'meeting_intent':
      if (schedulingLink) {
        return (
          `The prospect wants to schedule a meeting. Share the scheduling link directly: ${schedulingLink}. ` +
          'Keep the message to 2 lines — confirm enthusiasm and drop the link.'
        );
      }
      return (
        'The prospect wants to schedule a meeting. Confirm your enthusiasm and propose ' +
        '2–3 specific time slots as options (e.g., "Tuesday at 10am or Thursday at 2pm ET").'
      );

    case 'not_interested':
      return (
        'The prospect has declined. Write a gracious, 2–3 line closing message. ' +
        'Thank them briefly, leave the door open without any pressure. Nothing more.'
      );

    default:
      return 'Write a brief, professional follow-up that moves the conversation forward.';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tone guidance injected into every prompt
// ─────────────────────────────────────────────────────────────────────────────

function getToneGuidance(tone: ToneMode): string {
  switch (tone) {
    case 'soft':
      return 'Tone: soft and low-pressure. No direct asks. Keep language gentle and open-ended.';
    case 'balanced':
      return 'Tone: conversational and professional. One clear suggestion, but not pushy.';
    case 'direct':
      return 'Tone: confident and direct. Make a clear ask. Do not hedge.';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Playbook guidance formatter (pure)
// ─────────────────────────────────────────────────────────────────────────────

function buildPlaybookGuidance(c: ReplyPlaybookCase): string {
  const toLines = (rules: string[]) => rules.map(r => `- ${r}`).join('\n');

  const mustInclude = parseRules(c.must_include);
  const mustAvoid   = parseRules(c.must_avoid);

  const parts: string[] = [];
  parts.push(`Scenario:\n${c.scenario_summary}`);
  if (c.guidance)         parts.push(`How to respond:\n${c.guidance}`);
  if (c.intent)           parts.push(`Goal:\n${c.intent}`);
  if (c.tone)             parts.push(`Tone:\n${c.tone}`);
  if (mustInclude.length) parts.push(`Must include:\n${toLines(mustInclude)}`);
  if (mustAvoid.length)   parts.push(`Must avoid:\n${toLines(mustAvoid)}`);
  if (c.reply_example?.trim()) {
    parts.push(
      `Example of an ideal reply (use as style and structure reference — do NOT copy verbatim):\n` +
      `\`\`\`\n${c.reply_example.trim()}\n\`\`\``
    );
  }
  return parts.join('\n\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// System prompt — highest-authority instruction layer (Priority 1: playbook, Priority 2: skill)
// ─────────────────────────────────────────────────────────────────────────────

function buildSystemPrompt(opts: {
  writingSkill: string;
  playbookGuidance?: string;
}): string {
  const parts: string[] = [];

  parts.push(
    'You are a professional business development writer drafting email replies on behalf of Elad Golan.\n' +
    'Follow all instructions in STRICT PRIORITY ORDER:\n' +
    '  Priority 1 (MANDATORY): Playbook instructions — override everything else when present\n' +
    '  Priority 2: Writing style rules\n' +
    '  Priority 3: Company context\n' +
    '  Priority 4: Scenario strategy (default guidance only — overridden by any Playbook instruction)'
  );

  if (opts.playbookGuidance) {
    parts.push(
      '════════════════════════════════════════\n' +
      'PRIORITY 1 — PLAYBOOK INSTRUCTIONS (MANDATORY)\n' +
      'These instructions are NON-NEGOTIABLE and override all other guidance.\n' +
      '════════════════════════════════════════\n\n' +
      opts.playbookGuidance
    );
  }

  if (opts.writingSkill.trim()) {
    const label = opts.playbookGuidance ? 'PRIORITY 2' : 'PRIORITY 1';
    const note  = opts.playbookGuidance
      ? 'Apply these rules unless the Playbook above explicitly specifies otherwise.'
      : 'Apply these rules to every email.';
    parts.push(
      `════════════════════════════════════════\n${label} — WRITING STYLE RULES\n${note}\n════════════════════════════════════════\n\n` +
      opts.writingSkill.trim()
    );
  }

  parts.push(
    '════════════════════════════════════════\n' +
    'PUNCTUATION RULES (MANDATORY — NO EXCEPTIONS)\n' +
    '════════════════════════════════════════\n\n' +
    '* Never use em dashes (—).\n' +
    '* Never use en dashes (–).\n' +
    '* Use only the standard hyphen-minus (-).\n' +
    '* If a sentence would normally use an em dash, use a regular hyphen instead.'
  );

  return parts.join('\n\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// User prompt — task context (company, prospect, inbound email, scenario)
// ─────────────────────────────────────────────────────────────────────────────

function buildUserPrompt(opts: {
  classification: string;
  temperature: Temperature;
  toneMode: ToneMode;
  goal: Goal;
  interestLevel: string | null;
  subject: string | null;
  bodyText: string | null;
  lead: { first_name: string; last_name: string | null; company: string; role: string | null; status: string };
  conversationHistory: Array<{ subject: string | null; body_text: string | null; created_at: Date }>;
  schedulingLink: string | undefined;
  companyProfile: string;
  hasPlaybook: boolean;
  campaignNotes?: string;
}): string {
  const strategy  = getStrategyInstructions(opts.classification, opts.temperature, opts.schedulingLink);
  const toneGuide = getToneGuidance(opts.toneMode);

  const historyLines =
    opts.conversationHistory.length > 0
      ? opts.conversationHistory
          .map((e, i) => {
            const date = e.created_at.toISOString().slice(0, 10);
            return `[Our email ${i + 1} — ${date}]\nSubject: ${e.subject ?? '(none)'}\n${(e.body_text ?? '').slice(0, 400)}`;
          })
          .join('\n\n')
      : '(no prior outbound emails found)';

  const companySection = opts.companyProfile.trim()
    ? `## Company Context (Who We Are)\n${opts.companyProfile.trim()}\n\nUse this context to write accurately. Never use placeholder text like [Your Company].`
    : `## Company Context\n(Not configured — do NOT use placeholder text. Write generically but professionally.)`;

  const campaignNotesSection = opts.campaignNotes?.trim()
    ? `## Campaign-Specific Instructions\nApply the following campaign notes when writing this reply:\n\n${opts.campaignNotes.trim()}`
    : '';

  // ── Internal thinking instruction ─────────────────────────────────────────
  const thinkingInstruction = `## Before Writing — Internal Decision (do not output this)
Decide internally:
1. What is the dominant purpose of this email? (move forward OR position for timing)
2. Is the main objective: timing / process / meeting / referral / close?
3. What is the single CTA?
4. Is the tone too soft, too pushy, or balanced?
Only after deciding, write the email.`;

  // ── Scenario strategy — secondary when playbook is active ─────────────────
  const scenarioLabel = opts.hasPlaybook
    ? '## Scenario Strategy (SECONDARY — Playbook in system context takes priority)'
    : '## Scenario Strategy';
  const strategyNote = opts.hasPlaybook
    ? 'Default strategy (apply only where Playbook does not specify):'
    : 'Strategy for this scenario:';

  const scenarioSection = `${scenarioLabel}
Classification: ${opts.classification}
Temperature: ${opts.temperature}
Goal: ${opts.goal}
${toneGuide}

${strategyNote} ${strategy}`;

  // ── Prospect and conversation context ────────────────────────────────────
  const prospectSection = `## Prospect
- Name: ${opts.lead.first_name}${opts.lead.last_name ? ' ' + opts.lead.last_name : ''}
- Company: ${opts.lead.company}
- Role: ${opts.lead.role ?? 'Unknown'}
- CRM status: ${opts.lead.status}
- Interest level: ${opts.interestLevel ?? 'unknown'}`;

  const inboundSection = `## Their Inbound Email
Subject: ${opts.subject ?? '(no subject)'}
Body:
${(opts.bodyText ?? '').slice(0, 1000)}`;

  const historySection = `## Our Prior Emails to Them
${historyLines}`;

  // ── Output format ─────────────────────────────────────────────────────────
  const outputSection = `## Output Format
Return ONLY this JSON object — no markdown, no explanation, no comments:
{
  "subject": "...",
  "body": "..."
}

MANDATORY RULES FOR THE BODY FIELD — NO EXCEPTIONS:
1. The body MUST start with the greeting: Hi [Name],
   Use "${opts.lead.first_name}" as the default name.
   EXCEPTION: if the inbound email reveals a different or corrected spelling of the prospect's name
   (e.g., they signed their name differently or pointed out a misspelling), use the correct name
   from their email instead. Never skip the greeting. Never start directly with the email body.
2. The body MUST NOT include a signature, sign-off, or closing line. Do not write "Best,",
   "Regards,", your name, or any valediction. End the body with the last sentence of the
   message only. The professional HTML signature is appended automatically by the system.

Do not omit or alter either requirement under any circumstances.`;

  const sections = [
    companySection,
    campaignNotesSection,
    thinkingInstruction,
    scenarioSection,
    prospectSection,
    inboundSection,
    historySection,
    outputSection,
  ].filter(Boolean);

  return sections.join('\n\n---\n\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI call
// ─────────────────────────────────────────────────────────────────────────────

async function callOpenAIForReply(
  systemPrompt: string,
  userPrompt: string,
  hasPlaybook: boolean,
): Promise<{ subject: string; body: string }> {
  const client = getOpenAIClient();

  const response = await client.chat.completions.create({
    model: getSetting('openai_model') ?? 'gpt-4o-mini',
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: userPrompt },
    ],
    temperature: hasPlaybook ? 0.1 : 0.3,
    max_tokens: 700,
  });

  const raw = response.choices[0]?.message?.content?.trim() ?? '';
  if (!raw) throw new Error('OpenAI returned empty response for reply generation');

  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`Reply generation: OpenAI response is not valid JSON: ${cleaned.slice(0, 200)}`);
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.subject !== 'string' || typeof obj.body !== 'string') {
    throw new Error(`Reply generation: missing "subject" or "body" in response: ${cleaned.slice(0, 200)}`);
  }

  return { subject: obj.subject, body: obj.body };
}

// ─────────────────────────────────────────────────────────────────────────────
// Playbook compliance validator
// Returns violations for must_include (absent concepts) and must_avoid (present concepts).
// Uses 50%-keyword-match heuristic: lightweight, no extra LLM calls.
// ─────────────────────────────────────────────────────────────────────────────

interface PlaybookViolation {
  type: 'must_include' | 'must_avoid';
  requirement: string;
}

function validatePlaybookCompliance(
  body: string,
  playbook: ReplyPlaybookCase,
): PlaybookViolation[] {
  const violations: PlaybookViolation[] = [];
  const bodyLower = body.toLowerCase();
  const keyWords  = (text: string): string[] => text.toLowerCase().match(/\b[a-z]{4,}\b/g) ?? [];

  for (const req of parseRules(playbook.must_include)) {
    const words   = keyWords(req);
    if (words.length === 0) continue;
    const matched = words.filter(w => bodyLower.includes(w));
    if (matched.length < Math.ceil(words.length * 0.5)) {
      violations.push({ type: 'must_include', requirement: req });
    }
  }

  for (const prohibition of parseRules(playbook.must_avoid)) {
    const words   = keyWords(prohibition);
    if (words.length === 0) continue;
    const matched = words.filter(w => bodyLower.includes(w));
    if (matched.length >= Math.ceil(words.length * 0.5)) {
      violations.push({ type: 'must_avoid', requirement: prohibition });
    }
  }

  return violations;
}

// ─────────────────────────────────────────────────────────────────────────────
// Generate a reply draft for a single classified EmailEvent
// ─────────────────────────────────────────────────────────────────────────────

export async function generateReplyForEvent(
  eventId: string,
  overridePlaybookCaseId?: string
): Promise<GenerateResult> {
  const event = await prisma.emailEvent.findUnique({
    where: { id: eventId },
    include: {
      lead: {
        select: {
          id: true, first_name: true, last_name: true,
          company: true, role: true, status: true, email_suppressed: true,
        },
      },
      reply_draft: { select: { id: true } },
    },
  });

  if (!event) {
    return { status: 'error', reason: 'EmailEvent not found' };
  }

  // ── Gate 1: must be fully classified ────────────────────────────────────
  if (event.classification_status !== 'classified') {
    const reason = `classification_status is "${event.classification_status ?? 'null'}", expected "classified"`;
    logger.info('[REPLY] Skipped', { eventId, reason });
    return { status: 'skipped', reason };
  }

  // ── Gate 2: classification must exist and not be in the no-reply set ───
  if (!event.ai_classification) {
    const reason = 'event has no ai_classification';
    logger.info('[REPLY] Skipped', { eventId, reason });
    return { status: 'skipped', reason };
  }

  if (NO_REPLY_CLASSIFICATIONS.has(event.ai_classification)) {
    const reason = `classification "${event.ai_classification}" does not warrant a reply`;
    logger.info('[REPLY] Skipped', { eventId, reason });
    return { status: 'skipped', reason };
  }

  // not_interested always gets a gracious close reply regardless of message length or terminal status.
  const isNotInterestedClose = event.ai_classification === 'not_interested';

  // ── Gate 3: empty body guard ─────────────────────────────────────────────
  // The AI classification is the quality gate — if the AI assigned a specific actionable
  // classification (meeting_intent, clarifying, rfp_requested, etc.), we trust it and
  // generate a draft regardless of body length. Only skip truly empty bodies.
  if (!(event.body_text ?? '').trim()) {
    const reason = 'message body is empty';
    logger.info('[REPLY] Skipped', { eventId, reason });
    return { status: 'skipped', reason };
  }

  // ── Gate 4: must have a linked, non-suppressed lead and a campaign ───────
  if (!event.lead_id || !event.lead) {
    const reason = 'event has no linked lead';
    logger.info('[REPLY] Skipped', { eventId, reason });
    return { status: 'skipped', reason };
  }

  if (!event.campaign_id) {
    // Event was matched via Priority 3 (sender-email); no campaign context was captured at
    // inbox-sync time. Fallback: resolve campaign_id from the lead's most recent active
    // CampaignLead and persist it so future pipeline runs skip this fallback.
    const activeCampaignLead = await prisma.campaignLead.findFirst({
      where: {
        lead_id: event.lead_id,
        campaign: { status: 'active' },
      },
      orderBy: { updated_at: 'desc' },
      select: { campaign_id: true },
    });

    if (!activeCampaignLead) {
      const reason = 'event has no campaign_id and lead has no active campaign — cannot create Draft';
      logger.warn('[REPLY] Skipped — campaign_id unresolvable', {
        eventId,
        leadId: event.lead_id,
        reason,
      });
      return { status: 'skipped', reason };
    }

    await prisma.emailEvent.update({
      where: { id: eventId },
      data: { campaign_id: activeCampaignLead.campaign_id },
    });

    logger.info('[REPLY] campaign_id resolved via active CampaignLead fallback', {
      eventId,
      leadId: event.lead_id,
      resolvedCampaignId: activeCampaignLead.campaign_id,
    });

    event.campaign_id = activeCampaignLead.campaign_id;
  }

  if (event.lead.email_suppressed) {
    const reason = 'lead email is suppressed';
    logger.info('[REPLY] Skipped', { eventId, leadId: event.lead_id, reason });
    return { status: 'skipped', reason };
  }

  if (!isNotInterestedClose && REPLY_BLOCKED_LEAD_STATUSES.has(event.lead.status)) {
    const reason = `lead is in terminal status "${event.lead.status}"`;
    logger.info('[REPLY] Skipped', { eventId, leadId: event.lead_id, reason });
    return { status: 'skipped', reason };
  }

  // ── Gate 5 (idempotency): one reply draft per inbound event ─────────────
  if (event.reply_draft) {
    const reason = `reply draft already exists: ${event.reply_draft.id}`;
    logger.info('[REPLY] Skipped', { eventId, reason });
    return { status: 'skipped', reason };
  }

  // ── Derive temperature and tone ──────────────────────────────────────────
  const temperature = deriveTemperature(event.ai_classification, event.interest_level);
  const toneMode    = deriveToneMode(temperature);
  const goal        = RESPONSE_GOAL[event.ai_classification] ?? 'build_trust';

  // ── Playbook matching (Phase 3: match, gate, inject guidance) ────────────
  let validPlaybookCase: ReplyPlaybookCase | null = null;

  if (overridePlaybookCaseId) {
    // Manual override: use the specified case directly, skip auto-matching
    const overrideCase = await prisma.replyPlaybookCase.findUnique({
      where: { id: overridePlaybookCaseId },
    });
    validPlaybookCase = overrideCase?.status === 'approved' ? overrideCase : null;
    logger.info('reply_playbook_override', {
      event_id:         event.id,
      override_case_id: overridePlaybookCaseId,
      resolved:         validPlaybookCase?.id ?? null,
    });
  } else {
    // Auto-match: find the best approved case by classification + Jaccard score
    const playbookMatch = await findMatchingCase({
      classification: event.ai_classification,
      interestLevel:  event.interest_level,
      bodyText:       event.body_text,
    });
    logger.info('reply_playbook_match_checked', {
      event_id:       event.id,
      lead_id:        event.lead_id,
      classification: event.ai_classification,
      interest_level: event.interest_level,
      matched:        !!playbookMatch.case,
      case_id:        playbookMatch.case?.id    ?? null,
      case_title:     playbookMatch.case?.title ?? null,
      score:          playbookMatch.score,
      reason:         playbookMatch.reason,
    });

    const PLAYBOOK_SCORE_THRESHOLD = 0.3;
    validPlaybookCase =
      playbookMatch.case !== null && playbookMatch.score >= PLAYBOOK_SCORE_THRESHOLD
        ? playbookMatch.case
        : null;

    const requirePlaybookMatch = getSetting('require_playbook_match') === 'true';
    if (requirePlaybookMatch && !validPlaybookCase) {
      const reason = `require_playbook_match is enabled — no playbook case matched (score=${playbookMatch.score.toFixed(2)})`;
      logger.info('[REPLY] Skipped', { eventId, reason });
      return { status: 'skipped', reason };
    }

    // Non-blocking: queue unmatched events for human review
    if (!validPlaybookCase) {
      void createReviewItemIfNotExists({
        event_id:       event.id,
        lead_id:        event.lead_id,
        classification: event.ai_classification,
        interest_level: event.interest_level,
        body_text:      event.body_text,
        match_score:    playbookMatch.score,
        match_reason:   playbookMatch.reason,
      }).catch((err: unknown) => {
        logger.warn('[REPLY] Failed to create playbook review item', {
          eventId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    logger.info('reply_playbook_applied', {
      event_id: event.id,
      case_id:  validPlaybookCase?.id ?? null,
      score:    playbookMatch.score,
      used:     validPlaybookCase !== null,
    });
  }

  const playbookGuidance = validPlaybookCase ? buildPlaybookGuidance(validPlaybookCase) : undefined;

  // ── Conversation history (last 3 outbound, oldest first) ─────────────────
  const [history, campaignRow] = await Promise.all([
    prisma.emailEvent.findMany({
      where: { lead_id: event.lead_id, event_type: 'sent' },
      orderBy: { created_at: 'desc' },
      take: 3,
      select: { subject: true, body_text: true, created_at: true },
    }),
    event.campaign_id
      ? prisma.campaign.findUnique({ where: { id: event.campaign_id }, select: { notes: true } })
      : null,
  ]);

  const companyProfile = getSetting('company_profile') ?? '';
  const writingSkill   = getSkill('content_writing_elad');
  const skillApplied   = writingSkill.length > 0;

  const systemPrompt = buildSystemPrompt({ writingSkill, playbookGuidance });
  const userPrompt   = buildUserPrompt({
    classification: event.ai_classification,
    temperature,
    toneMode,
    goal,
    interestLevel: event.interest_level,
    subject: event.subject,
    bodyText: event.body_text,
    lead: event.lead,
    conversationHistory: history.reverse(),
    schedulingLink: getSetting('calendly_link') ?? config.schedulingLink,
    companyProfile,
    hasPlaybook: validPlaybookCase !== null,
    campaignNotes: campaignRow?.notes ?? undefined,
  });

  logger.info('[REPLY] Prompt built', {
    eventId,
    skillApplied,
    hasCompanyProfile: companyProfile.length > 0,
    hasPlaybook: validPlaybookCase !== null,
    systemPromptChars: systemPrompt.length,
    userPromptChars: userPrompt.length,
  });

  let generated: { subject: string; body: string };
  try {
    generated = await callOpenAIForReply(systemPrompt, userPrompt, validPlaybookCase !== null);
    logger.info('[REPLY] RAW BODY END:', { tail: generated.body.slice(-60) });
    if (!/^Hi\b/i.test(generated.body.trimStart())) {
      generated.body = `Hi ${event.lead.first_name},\n\n` + generated.body.trimStart();
      logger.info('[REPLY] Greeting prepended');
    }

    // ── Playbook compliance check — regenerate once on violation ────────────
    if (validPlaybookCase) {
      const violations = validatePlaybookCompliance(generated.body, validPlaybookCase);
      if (violations.length > 0) {
        logger.warn('[REPLY] Playbook violations — regenerating', {
          eventId,
          violations: violations.map(v => `${v.type}: ${v.requirement}`),
        });
        const violationFeedback = violations
          .map(v =>
            v.type === 'must_include'
              ? `MISSING: "${v.requirement}" must appear in the reply`
              : `PROHIBITED: "${v.requirement}" must NOT appear in the reply`,
          )
          .join('\n');
        const correctionPrompt =
          userPrompt +
          '\n\n---\n\n## CORRECTION REQUIRED\n' +
          'Your previous draft violated these Playbook rules. Rewrite and fix all violations:\n' +
          violationFeedback;
        try {
          generated = await callOpenAIForReply(systemPrompt, correctionPrompt, true);
          if (!/^Hi\b/i.test(generated.body.trimStart())) {
            generated.body = `Hi ${event.lead.first_name},\n\n` + generated.body.trimStart();
          }
          logger.info('[REPLY] Regenerated after playbook violations', { eventId });
        } catch (regenErr) {
          logger.warn('[REPLY] Regeneration failed — using original draft', {
            eventId,
            error: regenErr instanceof Error ? regenErr.message : String(regenErr),
          });
        }
      }
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.error('[REPLY] OpenAI call failed', { eventId, error: reason });
    return { status: 'error', reason };
  }

  generated.subject = generated.subject.replace(/—/g, '-').replace(/–/g, '-');
  generated.body    = generated.body.replace(/—/g, '-').replace(/–/g, '-');

  const draft = await prisma.draft.create({
    data: {
      lead_id: event.lead_id,
      campaign_id: event.campaign_id,
      campaign_step_id: null,
      draft_type: 'reply',
      source_event_id: event.id,
      subject: generated.subject,
      body: generated.body,
      status: 'pending',
      playbook_case_id: validPlaybookCase?.id ?? null,
    },
  });

  logger.info('[REPLY] Draft generated', {
    draftId: draft.id,
    eventId,
    leadId: event.lead_id,
    classification: event.ai_classification,
    confidence: event.ai_confidence,
    temperature,
    toneMode,
    goal,
    interestLevel: event.interest_level,
  });

  return { status: 'generated', draftId: draft.id };
}

// ─────────────────────────────────────────────────────────────────────────────
// TODO (future — Phase 8: AI Campaign Template Generation)
// When building AI-generated first-touch / follow-up campaign emails, reuse the same skill:
//
//   import { getSkill } from './skills.service';
//   import { getSetting } from './settings.service';
//
//   const writingSkill   = getSkill('content_writing_elad');
//   const companyProfile = getSetting('company_profile') ?? '';
//
// Pass both into a buildCampaignPrompt() that mirrors buildReplyPrompt() above.
// Manual {variable} template rendering in template.service.ts must remain unchanged.

// ─────────────────────────────────────────────────────────────────────────────
// Batch: generate reply drafts for all eligible classified events
// ─────────────────────────────────────────────────────────────────────────────

export async function generateReplyDrafts(): Promise<GenerateBatchStats> {
  const stats: GenerateBatchStats = { generated: 0, skipped: 0, errors: 0, details: [] };

  const events = await prisma.emailEvent.findMany({
    where: {
      event_type: 'reply',
      lead_id: { not: null },
      classification_status: 'classified',
      ai_classification: { notIn: Array.from(NO_REPLY_CLASSIFICATIONS) },
      reply_draft: { is: null },
    },
    orderBy: { classified_at: 'asc' },
    take: 50,
    select: { id: true },
  });

  logger.info('[REPLY] Starting batch draft generation', { count: events.length });

  for (const { id: eventId } of events) {
    try {
      const result = await generateReplyForEvent(eventId);

      if (result.status === 'generated') stats.generated++;
      else if (result.status === 'skipped') stats.skipped++;
      else stats.errors++;

      stats.details.push({
        event_id: eventId,
        status: result.status,
        ...(result.reason ? { reason: result.reason } : {}),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error('[REPLY] Unexpected error', { eventId, error: reason });
      stats.errors++;
      stats.details.push({ event_id: eventId, status: 'error', reason });
    }
  }

  logger.info('[REPLY] Batch complete', {
    generated: stats.generated,
    skipped: stats.skipped,
    errors: stats.errors,
  });

  return stats;
}
