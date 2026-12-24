import { createHmac, randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

/**
 * Signed admin session cookies.
 *
 * The session cookie used to hold the bare role ("admin"), so anyone could set it by hand
 * and get full access. Both cookies are now HMAC-signed and carry an expiry:
 *   associatte_admin = <role>.<exp>.<sig>
 *   associatte_perms = <base64 permissions>.<exp>.<sig>
 * An unsigned, tampered or expired cookie counts as signed out.
 *
 * Secret: ADMIN_SESSION_SECRET; when it is not set, a key derived from MONGODB_URI (already a
 * server-only secret) so existing deployments keep working without a new env var.
 * Runs in Node.js (route handlers, server components and proxy.ts — Next 16 proxy is Node).
 */

export const SESSION_TTL_SECONDS = 60 * 60 * 8; // 8 hours, as before

function secret(): Buffer {
  const s = process.env.ADMIN_SESSION_SECRET || process.env.MONGODB_URI;
  if (!s) {
    if (process.env.NODE_ENV === 'production') throw new Error('ADMIN_SESSION_SECRET (or MONGODB_URI) must be set');
    return createHash('sha256').update('associatte-dev-only-session-key').digest();
  }
  return createHash('sha256').update(`associatte-admin-session:${s}`).digest();
}

const sign = (payload: string) => createHmac('sha256', secret()).update(payload).digest('base64url');

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** "<value>.<exp>.<sig>" for a cookie, valid for SESSION_TTL_SECONDS. */
export function signValue(value: string, ttl = SESSION_TTL_SECONDS): string {
  const exp = Math.floor(Date.now() / 1000) + ttl;
  return `${value}.${exp}.${sign(`${value}.${exp}`)}`;
}

/** The value inside a signed cookie, or null when missing, tampered or expired. */
export function verifyValue(token: string | undefined | null): string | null {
  if (!token) return null;
  const last = token.lastIndexOf('.');
  const mid = token.lastIndexOf('.', last - 1);
  if (mid <= 0) return null;
  const value = token.slice(0, mid);
  const exp = Number(token.slice(mid + 1, last));
  const sig = token.slice(last + 1);
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return null;
  try {
    return safeEqual(sig, sign(`${value}.${exp}`)) ? value : null;
  } catch {
    return null;
  }
}

// ---------- passwords ----------

/** scrypt hash: "scrypt$<salt>$<hash>". */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('base64url');
  return `scrypt$${salt}$${scryptSync(password, salt, 32).toString('base64url')}`;
}

export const isHashed = (stored: string | undefined) => typeof stored === 'string' && stored.startsWith('scrypt$');

/** Compares a password with a stored hash, or (older records) with a plaintext password. */
export function checkPassword(password: string, stored: string | undefined): boolean {
  if (typeof stored !== 'string' || !stored) return false;
  if (isHashed(stored)) {
    const [, salt, hash] = stored.split('$');
    try {
      return timingSafeEqual(scryptSync(password, salt, 32), Buffer.from(hash, 'base64url'));
    } catch {
      return false;
    }
  }
  return safeEqual(password, stored);
}

// ---------- login rate limit (per server instance) ----------

const attempts = new Map<string, { n: number; until: number }>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 8;

/** Seconds to wait when this key has too many failed logins, else 0. */
export function loginBlockedFor(key: string): number {
  const a = attempts.get(key);
  if (!a || a.until < Date.now()) return 0;
  return a.n >= MAX_FAILS ? Math.ceil((a.until - Date.now()) / 1000) : 0;
}

export function noteLoginFailure(key: string): void {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.until < now) attempts.set(key, { n: 1, until: now + WINDOW_MS });
  else a.n++;
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
}

export const clearLoginFailures = (key: string) => void attempts.delete(key);
