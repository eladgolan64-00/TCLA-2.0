// Renders template subject/body by replacing {placeholder} tokens with lead data.
// Throws TemplateRenderError if any placeholder is missing or empty.

const PLACEHOLDER_RE = /\{(\w+)\}/g;

export type TemplateVariables = Record<string, string | undefined | null>;

export interface RenderResult {
  subject: string;
  body: string;
}

export class TemplateRenderError extends Error {
  constructor(
    message: string,
    public readonly unresolvedVariables: string[]
  ) {
    super(message);
    this.name = 'TemplateRenderError';
  }
}

function renderText(
  text: string,
  variables: TemplateVariables
): { rendered: string; unresolved: string[] } {
  const unresolved: string[] = [];

  const rendered = text.replace(PLACEHOLDER_RE, (_match, key: string) => {
    const value = variables[key];
    if (value === undefined || value === null || value.trim() === '') {
      unresolved.push(key);
      return _match; // keep original so detection works
    }
    return value;
  });

  return { rendered, unresolved };
}

export function renderTemplate(
  subject: string,
  body: string,
  variables: TemplateVariables
): RenderResult {
  const subjectResult = renderText(subject, variables);
  const bodyResult = renderText(body, variables);

  const allUnresolved = [
    ...new Set([...subjectResult.unresolved, ...bodyResult.unresolved]),
  ];

  if (allUnresolved.length > 0) {
    throw new TemplateRenderError(
      `Unresolved template variables: ${allUnresolved.map((v) => `{${v}}`).join(', ')}`,
      allUnresolved
    );
  }

  return { subject: subjectResult.rendered, body: bodyResult.rendered };
}

export function hasUnresolvedVariables(text: string): boolean {
  return PLACEHOLDER_RE.test(text);
}

// Resets lastIndex since we reuse the regex across calls
export function checkUnresolved(subject: string, body: string): string[] {
  PLACEHOLDER_RE.lastIndex = 0;
  const subjectMatches = [...subject.matchAll(PLACEHOLDER_RE)].map((m) => m[1] as string);
  PLACEHOLDER_RE.lastIndex = 0;
  const bodyMatches = [...body.matchAll(PLACEHOLDER_RE)].map((m) => m[1] as string);
  return [...new Set([...subjectMatches, ...bodyMatches])];
}

export function buildLeadVariables(lead: {
  first_name: string;
  last_name?: string | null;
  email: string;
  company: string;
  role?: string | null;
}): TemplateVariables {
  return {
    first_name: lead.first_name,
    last_name: lead.last_name ?? undefined,
    email: lead.email,
    company: lead.company,
    role: lead.role ?? undefined,
  };
}
