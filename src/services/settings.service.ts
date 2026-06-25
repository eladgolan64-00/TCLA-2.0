import { prisma } from '../db';
import { encrypt, decrypt } from './crypto.service';
import { logger } from '../logger';
import { config } from '../config';

export const MASK = '••••••••';

export interface SettingDef {
  key: string;
  label: string;
  description: string;
  is_sensitive: boolean;
  placeholder?: string;
}

export interface SettingGroup {
  id: string;
  label: string;
  description: string;
  keys: string[];
}

export const SETTING_DEFS: SettingDef[] = [
  {
    key: 'outlook_client_id',
    label: 'Client ID',
    description: 'Azure AD Application (client) ID',
    is_sensitive: false,
    placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  },
  {
    key: 'outlook_client_secret',
    label: 'Client Secret',
    description: 'Azure AD app client secret value',
    is_sensitive: true,
    placeholder: 'Your Azure app client secret',
  },
  {
    key: 'outlook_tenant_id',
    label: 'Tenant ID',
    description: 'Azure AD Directory (tenant) ID',
    is_sensitive: false,
    placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  },
  {
    key: 'outlook_user_email',
    label: 'User Email',
    description: 'Email address to read inbox from',
    is_sensitive: false,
    placeholder: 'you@company.com',
  },
  {
    key: 'openai_api_key',
    label: 'API Key',
    description: 'OpenAI API key (sk-...)',
    is_sensitive: true,
    placeholder: 'sk-...',
  },
  {
    key: 'openai_model',
    label: 'Model',
    description: 'OpenAI model for classification and reply generation',
    is_sensitive: false,
    placeholder: 'gpt-4o-mini',
  },
  {
    key: 'calendly_link',
    label: 'Calendly Link',
    description: 'Scheduling link included in meeting_intent reply drafts',
    is_sensitive: false,
    placeholder: 'https://calendly.com/yourname',
  },
  {
    key: 'email_from',
    label: 'From Email',
    description: 'Sender address shown in outgoing emails',
    is_sensitive: false,
    placeholder: 'noreply@company.com',
  },
  {
    key: 'company_profile',
    label: 'Company Profile',
    description: 'Who you are and what you offer — injected into every AI-written email so the AI never uses placeholder text',
    is_sensitive: false,
    placeholder: 'e.g. Tamooz is a B2B marketing agency specializing in trade show promotion and industrial lead generation. We help manufacturers increase qualified pipeline through targeted outbound campaigns and event marketing.',
  },
  {
    key: 'require_playbook_match',
    label: 'Require Playbook Match',
    description: 'If set to "true", reply drafts are skipped when no approved playbook case matches the inbound email',
    is_sensitive: false,
    placeholder: 'false',
  },
  {
    key: 'signature_html',
    label: 'HTML Email Signature',
    description: 'Table-based HTML with fully inline CSS, appended to every outbound email. Must start with <!-- TCLA-SIG-BEGIN --> and end with <!-- TCLA-SIG-END -->. Leave blank to use the built-in Tamooz signature. Click "Reset to default" to clear and restore the built-in signature.',
    is_sensitive: false,
    placeholder: '<!-- TCLA-SIG-BEGIN -->\n<table ...>...</table>\n<!-- TCLA-SIG-END -->',
  },
  {
    key: 'signature_text',
    label: 'Plain Text Signature',
    description: 'Plain text fallback stored in the email audit log (not sent — only for logging). Leave blank to use the built-in default.',
    is_sensitive: false,
    placeholder: 'Elad Golan\nBusiness Development Manager\nTamooz Marketing Communications\nT: +44.203.808.7802 | M: +44.204.577.1334\nelad.golan@tamooz.eu | www.tamooz.net',
  },
];

export const SETTING_GROUPS: SettingGroup[] = [
  {
    id: 'outlook',
    label: 'Outlook Integration',
    description: 'Microsoft Graph API credentials for inbox reading',
    keys: ['outlook_client_id', 'outlook_client_secret', 'outlook_tenant_id', 'outlook_user_email'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'API key and model used for AI classification and reply generation',
    keys: ['openai_api_key', 'openai_model'],
  },
  {
    id: 'scheduling',
    label: 'Scheduling',
    description: 'Meeting scheduling link sent to interested leads',
    keys: ['calendly_link'],
  },
  {
    id: 'email',
    label: 'Email',
    description: 'Sender configuration for outgoing emails',
    keys: ['email_from'],
  },
  {
    id: 'ai_writing',
    label: 'AI Writing',
    description: 'Context the AI uses when generating reply drafts — set this to get accurate, non-generic emails',
    keys: ['company_profile'],
  },
  {
    id: 'playbook',
    label: 'Reply Playbook',
    description: 'Controls how approved playbook cases influence reply draft generation',
    keys: ['require_playbook_match'],
  },
  {
    id: 'signature',
    label: 'Email Signature',
    description: 'HTML and plain text signatures appended automatically to all outbound emails. Do not include a signature in email templates — it is added at send time.',
    keys: ['signature_html', 'signature_text'],
  },
];

// Env fallbacks — used when no DB row exists for a key
const ENV_FALLBACKS: Record<string, string | undefined> = {
  outlook_client_id: config.outlookClientId,
  outlook_client_secret: config.outlookClientSecret,
  outlook_tenant_id: config.outlookTenantId,
  outlook_user_email: config.outlookUserEmail,
  openai_api_key: config.openaiApiKey,
  openai_model: 'gpt-4o-mini',
  calendly_link: config.schedulingLink,
  email_from: config.emailFrom,
};

// In-memory cache: key → plaintext value (DB row overrides env)
const _cache = new Map<string, string>();

export async function loadSettingsIntoCache(): Promise<void> {
  if (!process.env.SETTINGS_ENCRYPTION_KEY) {
    logger.warn('[settings] SETTINGS_ENCRYPTION_KEY not set — sensitive values stored as plaintext');
  }
  const rows = await prisma.setting.findMany();
  _cache.clear();
  for (const row of rows) {
    try {
      _cache.set(row.key, row.is_sensitive ? decrypt(row.value) : row.value);
    } catch {
      logger.warn(`[settings] Failed to decrypt setting "${row.key}" — skipping`);
    }
  }
  logger.info(`[settings] Loaded ${_cache.size} settings from DB`);
}

// Returns plaintext value: DB cache first, then env fallback
export function getSetting(key: string): string | undefined {
  if (_cache.has(key)) return _cache.get(key)!;
  return ENV_FALLBACKS[key];
}

export async function getSettingsForApi(): Promise<{
  settings: Record<string, string>;
  groups: SettingGroup[];
  defs: SettingDef[];
}> {
  const settings: Record<string, string> = {};
  for (const def of SETTING_DEFS) {
    const value = getSetting(def.key) ?? '';
    settings[def.key] = def.is_sensitive && value ? MASK : value;
  }
  return { settings, groups: SETTING_GROUPS, defs: SETTING_DEFS };
}

// Internal use only — stores arbitrary keys bypassing SETTING_DEFS (used for OAuth tokens)
export async function storeSetting(key: string, value: string, isSensitive = true): Promise<void> {
  const stored = isSensitive ? encrypt(value) : value;
  await prisma.setting.upsert({
    where: { key },
    update: { value: stored, is_sensitive: isSensitive, label: key },
    create: { key, value: stored, is_sensitive: isSensitive, label: key },
  });
  _cache.set(key, value);
}

export async function updateSettings(updates: Record<string, string>): Promise<void> {
  for (const [key, value] of Object.entries(updates)) {
    if (value === MASK) continue; // sentinel: user didn't change this sensitive field
    const def = SETTING_DEFS.find(d => d.key === key);
    if (!def) continue;

    if (!value) {
      // Empty string: delete DB row so env fallback takes over
      await prisma.setting.deleteMany({ where: { key } });
      _cache.delete(key);
      continue;
    }

    const stored = def.is_sensitive ? encrypt(value) : value;
    await prisma.setting.upsert({
      where: { key },
      update: { value: stored, is_sensitive: def.is_sensitive, label: def.label },
      create: { key, value: stored, is_sensitive: def.is_sensitive, label: def.label },
    });
    _cache.set(key, value);
  }
}
