// Content Writing Skills loader.
// Reads .md skill files from src/skills/, caches them in memory.
// Skills are loaded once at startup via preloadSkills() and never re-read from disk.
//
// Usage:
//   getSkill('content_writing_elad')  → returns the full skill markdown string
//   preloadSkills()                   → called once in index.ts on startup

import fs from 'fs';
import path from 'path';
import { logger } from '../logger';

// Always resolves to <project_root>/src/skills/ regardless of working directory
const SKILLS_DIR = path.resolve(process.cwd(), 'src', 'skills');

const _cache = new Map<string, string>();

export function getSkill(name: string): string {
  if (_cache.has(name)) return _cache.get(name)!;

  const filePath = path.join(SKILLS_DIR, `${name}.md`);

  if (!fs.existsSync(filePath)) {
    logger.warn('[SKILLS] Skill file not found — writing quality will be degraded', {
      skill: name,
      path: filePath,
    });
    return '';
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  _cache.set(name, content);

  logger.info('[SKILLS] Skill loaded', {
    skill: name,
    chars: content.length,
  });

  return content;
}

// Call once on startup to warm the cache for all available skills.
export function preloadSkills(): void {
  if (!fs.existsSync(SKILLS_DIR)) {
    logger.warn('[SKILLS] Skills directory not found — no skills will be available', {
      path: SKILLS_DIR,
    });
    return;
  }

  const files = fs.readdirSync(SKILLS_DIR).filter((f) => f.endsWith('.md'));

  if (files.length === 0) {
    logger.warn('[SKILLS] No skill files found in skills directory', { path: SKILLS_DIR });
    return;
  }

  for (const file of files) {
    const name = path.basename(file, '.md');
    getSkill(name);
  }

  logger.info('[SKILLS] All skills preloaded', {
    count: files.length,
    skills: files.map((f) => path.basename(f, '.md')),
  });
}

// Future use: invalidate cache entry (e.g. for hot-reload in development)
export function invalidateSkill(name: string): void {
  _cache.delete(name);
}
