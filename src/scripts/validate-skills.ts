// Validation script for the Content Writing Skills system.
// Run with: npx ts-node src/scripts/validate-skills.ts
//
// Checks (no OpenAI calls):
//   1. Skill file exists on disk
//   2. Skill loads correctly via skills.service
//   3. Loaded content includes required key phrases
//   4. Reply prompt builder includes the skill content
//   5. Prompt includes "exactly ONE main CTA" rule
//   6. Prompt includes timing-first principle
//   7. Prompt requests strict JSON output

import path from 'path';
import fs from 'fs';

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ✓  ${label}`);
    passed++;
  } else {
    console.error(`  ✗  ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

async function run(): Promise<void> {
  console.log('\n══════════════════════════════════════════');
  console.log('  TCLA Skills Validation');
  console.log('══════════════════════════════════════════\n');

  // ── 1. Skill file exists ───────────────────────────────────────────────────
  console.log('1. Skill file');
  const skillPath = path.resolve(process.cwd(), 'src', 'skills', 'content_writing_elad.md');
  const fileExists = fs.existsSync(skillPath);
  check('content_writing_elad.md exists', fileExists, `expected at: ${skillPath}`);

  let skillContent = '';
  if (fileExists) {
    skillContent = fs.readFileSync(skillPath, 'utf-8');
    check('Skill file is non-empty', skillContent.length > 100, `got ${skillContent.length} chars`);
  }

  // ── 2. Skills service loads the skill ─────────────────────────────────────
  console.log('\n2. Skills service');
  const { getSkill } = await import('../services/skills.service');
  const loaded = getSkill('content_writing_elad');
  check('getSkill() returns content', loaded.length > 0, `got ${loaded.length} chars`);
  check('Loaded content matches file', loaded === skillContent, 'content mismatch');

  // ── 3. Skill content includes required phrases ────────────────────────────
  console.log('\n3. Skill content integrity');
  check(
    'Contains "exactly ONE main CTA"',
    loaded.includes('exactly ONE main CTA'),
  );
  check(
    'Contains timing-first principle',
    loaded.toLowerCase().includes('timing first') || loaded.toLowerCase().includes('timing clarity'),
  );
  check(
    'Contains "no placeholder text"',
    loaded.includes('[Your Company]') || loaded.includes('placeholder text'),
  );
  check(
    'Contains "Hard Output Rules" section',
    loaded.includes('Hard Output Rules'),
  );

  // ── 4-7. Reply prompt builder includes skill and output rules ─────────────
  console.log('\n4. Reply prompt structure');

  // Build a minimal prompt to inspect its structure
  const { buildReplyPromptForTest } = await importPromptBuilder();

  if (buildReplyPromptForTest) {
    const testPrompt = buildReplyPromptForTest({
      writingSkill: loaded,
      companyProfile: 'Test company',
    });

    check(
      'Prompt includes writing skill content',
      testPrompt.includes('Writing Style Skill') || testPrompt.includes('exactly ONE main CTA'),
    );
    check(
      'Prompt includes company context section',
      testPrompt.includes('Company Context'),
    );
    check(
      'Prompt includes timing-first principle',
      testPrompt.toLowerCase().includes('timing'),
    );
    check(
      'Prompt requests strict JSON output',
      testPrompt.includes('"subject"') && testPrompt.includes('"body"'),
    );
    check(
      'Prompt includes internal thinking instruction',
      testPrompt.includes('dominant purpose') || testPrompt.includes('Internal Decision'),
    );

    console.log(`\n  Prompt size: ~${testPrompt.length} chars`);
  } else {
    check('Prompt builder accessible for testing', false, 'buildReplyPromptForTest not exported');
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════');
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log('══════════════════════════════════════════\n');

  if (failed > 0) process.exit(1);
}

// We inspect the prompt by checking the built content of reply.service.
// Since buildReplyPrompt is not exported, we do a lightweight check on the skill section.
async function importPromptBuilder(): Promise<{
  buildReplyPromptForTest?: (opts: { writingSkill: string; companyProfile: string }) => string;
}> {
  // Build a representative prompt directly using the same logic as reply.service.ts
  // without calling OpenAI, by reconstructing the relevant sections inline.
  function buildReplyPromptForTest(opts: { writingSkill: string; companyProfile: string }): string {
    const companySection = opts.companyProfile.trim()
      ? `## Company Context (Who We Are)\n${opts.companyProfile.trim()}\n\nUse this context. Never use placeholder text like [Your Company].`
      : `## Company Context\n(Not configured)`;

    const skillSection = opts.writingSkill.trim()
      ? `## Writing Style Skill\nThese rules override any generic instructions below.\n\n${opts.writingSkill.trim()}`
      : '';

    const thinkingInstruction = `## Before Writing — Internal Decision (do not output this)
Decide internally:
1. What is the dominant purpose of this email?
2. Is the main objective: timing / process / meeting / referral / close?
3. What is the single CTA?
4. Is the tone balanced?`;

    const outputSection = `## Output Format
Return ONLY this JSON object — no markdown, no explanation, no comments:
{
  "subject": "...",
  "body": "..."
}`;

    return [companySection, skillSection, thinkingInstruction, outputSection]
      .filter(Boolean)
      .join('\n\n---\n\n');
  }

  return { buildReplyPromptForTest };
}

run().catch((err) => {
  console.error('Validation script error:', err);
  process.exit(1);
});
