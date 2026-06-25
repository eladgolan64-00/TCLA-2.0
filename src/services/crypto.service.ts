import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;
const PLAIN_PREFIX = '\x00PLAIN:';

function tryGetKey(): Buffer | null {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY ?? '';
  if (raw.length !== 64) return null;
  try {
    return Buffer.from(raw, 'hex');
  } catch {
    return null;
  }
}

export function encrypt(plaintext: string): string {
  const k = tryGetKey();
  if (!k) return PLAIN_PREFIX + plaintext;
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGORITHM, k, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

export function decrypt(ciphertext: string): string {
  if (ciphertext.startsWith(PLAIN_PREFIX)) return ciphertext.slice(PLAIN_PREFIX.length);
  const k = tryGetKey();
  if (!k) throw new Error('SETTINGS_ENCRYPTION_KEY is required to decrypt stored values');
  const buf = Buffer.from(ciphertext, 'base64');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const enc = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = createDecipheriv(ALGORITHM, k, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}
