import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_KEY_PATH = path.resolve(process.cwd(), 'data', '.novexia-vault.key');
const CIPHER_ALGO = 'aes-256-gcm';
const PREFIX = 'v1';

/**
 * Server-side AES-256-GCM secret vault for encrypting sensitive Auto Trader / VPS
 * credentials at rest. Plaintext values are never written to disk or returned to clients.
 */
export class SecretVault {
  private readonly key: Buffer;

  constructor(options?: { keyPath?: string; disableDisk?: boolean; envSecret?: string }) {
    const envSecret = options?.envSecret ?? process.env.NOVEXIA_VAULT_SECRET ?? '';
    if (envSecret && envSecret.trim().length >= 16) {
      this.key = crypto.createHash('sha256').update(envSecret.trim(), 'utf8').digest();
      return;
    }

    const disableDisk = options?.disableDisk ?? process.env.NOVEXIA_DISABLE_DISK_STORE === '1';
    if (disableDisk) {
      this.key = crypto.randomBytes(32);
      return;
    }

    const keyPath = options?.keyPath ?? DEFAULT_KEY_PATH;
    try {
      if (fs.existsSync(keyPath)) {
        const hex = fs.readFileSync(keyPath, 'utf8').trim();
        if (/^[0-9a-f]{64}$/i.test(hex)) {
          this.key = Buffer.from(hex, 'hex');
          return;
        }
      }
      fs.mkdirSync(path.dirname(keyPath), { recursive: true });
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(keyPath, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(keyPath, 0o600);
      } catch {
        // Ignore on filesystems that do not support chmod
      }
      this.key = generated;
    } catch {
      this.key = crypto.randomBytes(32);
    }
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(CIPHER_ALGO, this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  decrypt(encoded: string | null | undefined): string | null {
    if (!encoded || typeof encoded !== 'string') return null;
    const parts = encoded.split(':');
    if (parts.length !== 4 || parts[0] !== PREFIX) return null;
    try {
      const iv = Buffer.from(parts[1], 'hex');
      const tag = Buffer.from(parts[2], 'hex');
      const data = Buffer.from(parts[3], 'hex');
      if (iv.length !== 12 || tag.length !== 16) return null;
      const decipher = crypto.createDecipheriv(CIPHER_ALGO, this.key, iv);
      decipher.setAuthTag(tag);
      const out = Buffer.concat([decipher.update(data), decipher.final()]);
      return out.toString('utf8');
    } catch {
      return null;
    }
  }
}

export function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return '••••••';
  return `${trimmed.slice(0, 3)}••••••••${trimmed.slice(-3)}`;
}
