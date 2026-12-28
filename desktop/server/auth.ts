import type { AleDb } from './db';
import { randomPairCode, randomToken, sha256Hex, tokenEqual } from './secrets';
import { AleError } from './errors';

export type Actor =
  | { kind: 'user'; uiSession: true; pinVerified: boolean }
  | { kind: 'device'; deviceId: string; pinVerified: boolean; uiSession: false }
  | { kind: 'agent'; uiSession: false; pinVerified: false };

export function canApprove(actor: Actor): boolean {
  return actor.kind === 'user' || actor.kind === 'device';
}

export function actorLabel(actor: Actor): string {
  if (actor.kind === 'device') return `device:${actor.deviceId}`;
  return actor.kind;
}

export class AuthService {
  readonly uiToken = randomToken();
  readonly agentToken = randomToken();
  private redeemFailures = new Map<string, { count: number; lockedUntil: number }>();

  constructor(private readonly db: AleDb) {}

  localUser(pinVerified = false): Actor {
    return { kind: 'user', uiSession: true, pinVerified };
  }

  agent(): Actor {
    return { kind: 'agent', uiSession: false, pinVerified: false };
  }

  actorFromToken(token: string, pinVerified: boolean): Actor | null {
    if (!token) return null;
    if (tokenEqual(token, this.uiToken)) return this.localUser(pinVerified);
    if (tokenEqual(token, this.agentToken)) return this.agent();
    const device = this.db.findDevice(sha256Hex(token));
    if (!device) return null;
    return { kind: 'device', deviceId: device.id, pinVerified, uiSession: false };
  }

  issuePairCode(now: Date): { code: string; expiresAt: string } {
    const code = randomPairCode();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
    this.db.addPairCode(sha256Hex(code), expiresAt, now.toISOString());
    return { code, expiresAt };
  }

  redeemPairCode(code: string, label: string, ip: string, now: Date): { token: string; deviceId: string } {
    const bucket = this.redeemFailures.get(ip) ?? { count: 0, lockedUntil: 0 };
    if (bucket.lockedUntil > now.getTime()) {
      throw new AleError('RATE_LIMITED', 'Too many pairing attempts. Wait a few minutes and try again.', 429);
    }
    const normalized = code.trim().toUpperCase();
    const ok = this.db.consumePairCode(sha256Hex(normalized), now.toISOString());
    if (!ok) {
      bucket.count += 1;
      if (bucket.count >= 8) {
        bucket.lockedUntil = now.getTime() + 5 * 60 * 1000;
        bucket.count = 0;
      }
      this.redeemFailures.set(ip, bucket);
      throw new AleError('BAD_CODE', 'That pairing code is invalid or expired.', 401);
    }
    this.redeemFailures.delete(ip);
    const token = randomToken();
    const deviceId = this.db.addDevice(sha256Hex(token), label.slice(0, 80) || 'iPhone', now.toISOString());
    this.db.audit(now.toISOString(), 'user', 'device_paired', { deviceId, label });
    return { token, deviceId };
  }
}
