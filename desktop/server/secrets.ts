import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function loadMasterKey(dataDir: string): Buffer {
  const file = path.join(dataDir, 'master.key');
  if (!fs.existsSync(file)) {
    const key = crypto.randomBytes(32);
    fs.writeFileSync(file, key, { mode: 0o600 });
    return key;
  }
  const key = fs.readFileSync(file);
  if (key.length !== 32) {
    throw new Error('ALE AI master key is damaged. Remove the data folder only if you accept losing saved secrets.');
  }
  return key;
}

export function encryptSecret(key: Buffer, plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function decryptSecret(key: Buffer, packed: string): string {
  const buf = Buffer.from(packed, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function hashPin(pin: string, salt = crypto.randomBytes(16).toString('hex')): { hash: string; salt: string } {
  const hash = crypto.scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { hash, salt };
}

export function verifyPin(pin: string, salt: string, expected: string): boolean {
  const actual = crypto.scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
  const wanted = Buffer.from(expected, 'hex');
  if (actual.length !== wanted.length) return false;
  return crypto.timingSafeEqual(actual, wanted);
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function tokenEqual(a: string, b: string): boolean {
  const left = crypto.createHash('sha256').update(a).digest();
  const right = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

export function randomToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function randomId(): string {
  return crypto.randomUUID();
}

const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomPairCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (const byte of bytes) out += PAIR_ALPHABET[byte % PAIR_ALPHABET.length];
  return out;
}
