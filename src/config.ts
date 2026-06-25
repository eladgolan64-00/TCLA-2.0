import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.string().default('3000'),
  DATABASE_URL: z.string().default('file:./dev.db'),
  EMAIL_FROM: z.string().default('noreply@tcla.dev'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // Phase 2: Outlook inbox reading — all optional, inbox sync is skipped when absent
  OUTLOOK_CLIENT_ID: z.string().optional(),
  OUTLOOK_CLIENT_SECRET: z.string().optional(),
  OUTLOOK_TENANT_ID: z.string().optional(),
  OUTLOOK_USER_EMAIL: z.string().optional(),
  // Phase 3: AI reply classification — optional, classification is skipped when absent
  OPENAI_API_KEY: z.string().optional(),
  // Phase 4: scheduling link used in meeting_intent replies (e.g. Calendly URL)
  SCHEDULING_LINK: z.string().optional(),
  // Settings page: protect /api/settings endpoint
  SETTINGS_ADMIN_TOKEN: z.string().optional(),
  // Settings page: encrypt sensitive values in DB (64-char hex = 32 bytes)
  SETTINGS_ENCRYPTION_KEY: z.string().optional(),
  // Phase 8: escalation emails for stuck conversations go to this address
  ELAD_EMAIL: z.string().default('elad.golan@tamooz.eu'),
  // Dev/test: when true, skip actual email sends and log the email body instead
  TEST_MODE: z.string().default('false'),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.format());
  process.exit(1);
}

export const config = {
  port: parseInt(parsed.data.PORT, 10),
  databaseUrl: parsed.data.DATABASE_URL,
  emailFrom: parsed.data.EMAIL_FROM,
  nodeEnv: parsed.data.NODE_ENV,
  isDev: parsed.data.NODE_ENV === 'development',
  outlookClientId: parsed.data.OUTLOOK_CLIENT_ID,
  outlookClientSecret: parsed.data.OUTLOOK_CLIENT_SECRET,
  outlookTenantId: parsed.data.OUTLOOK_TENANT_ID,
  outlookUserEmail: parsed.data.OUTLOOK_USER_EMAIL,
  openaiApiKey: parsed.data.OPENAI_API_KEY,
  schedulingLink: parsed.data.SCHEDULING_LINK,
  eladEmail: parsed.data.ELAD_EMAIL,
  testMode: parsed.data.TEST_MODE === 'true',
} as const;
