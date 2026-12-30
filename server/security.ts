import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from './config.ts';

export const ACCESS_COOKIE = 'hosorter_at';
export const REFRESH_COOKIE = 'hosorter_rt';
const ACCESS_MAX_AGE = 60 * 60; // 1 hour
const REFRESH_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateInviteToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function slugifyHospitalName(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base || 'hospital'}-${suffix}`;
}

/**
 * Inspect JWT payload 'aal' claim ONLY after cryptographic verification
 * via supabase.auth.getUser(token) has succeeded.
 */
export function extractJwtAal(verifiedAccessToken: string): 'aal1' | 'aal2' {
  try {
    const parts = verifiedAccessToken.split('.');
    if (parts.length !== 3) return 'aal1';
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload?.aal === 'aal2' ? 'aal2' : 'aal1';
  } catch {
    return 'aal1';
  }
}

export function buildCookieHeader(name: string, value: string, maxAgeSeconds: number): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'Secure',
  ];
  if (config.cookieSameSiteMode === 'none') {
    parts.push('SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function setAuthCookies(res: Response, accessToken: string, refreshToken: string): void {
  const cookies = [
    buildCookieHeader(ACCESS_COOKIE, accessToken, ACCESS_MAX_AGE),
    buildCookieHeader(REFRESH_COOKIE, refreshToken, REFRESH_MAX_AGE),
  ];
  res.setHeader('Set-Cookie', cookies);
}

export function clearAuthCookies(res: Response): void {
  const cookies = [
    buildCookieHeader(ACCESS_COOKIE, '', 0),
    buildCookieHeader(REFRESH_COOKIE, '', 0),
  ];
  res.setHeader('Set-Cookie', cookies);
}

/**
 * Verifies CSRF protection for state-changing requests authenticated via cookies.
 * Accepts either matching Origin against Host/X-Forwarded-Host or explicit custom header.
 */
export function isCsrfRequestValid(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const customHeader = req.get('x-requested-with');
  if (customHeader === 'Hosorter') return true;

  const origin = req.get('origin');
  const host = req.get('x-forwarded-host') || req.get('host');
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
      if (config.corsAllowedOrigins.includes(origin)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Validates actual file magic bytes against declared MIME type to prevent disguised uploads.
 */
export function verifyFileMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;
  switch (mimeType) {
    case 'image/png':
      return (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47
      );
    case 'image/jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/webp':
      return (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'application/pdf':
      return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    default:
      return false;
  }
}

export function sanitizeFilename(filename: string): string {
  return filename
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .slice(0, 80);
}

export function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'application/pdf':
      return 'pdf';
    default:
      return 'bin';
  }
}

/**
 * Strips privileged/tenant fields from arbitrary request bodies before validation
 * so manipulated payloads cannot escalate roles or swap hospital ownership.
 */
export function stripUntrustedKeys<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const blocked = new Set([
    'hospital_id',
    'hospitalId',
    'user_id',
    'userId',
    'is_super_admin',
    'isSuperAdmin',
    'platform_admin',
    'platformAdmin',
    'role',
    'permissions',
    'aal',
  ]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!blocked.has(k)) clean[k] = v;
  }
  return clean;
}

export type MedicineStatus = 'available' | 'low_stock' | 'out_of_stock' | 'expired';

export function computeMedicineStatus(
  stockQuantity: number,
  lowStockThreshold: number,
  expiryDate: string
): MedicineStatus {
  const today = new Date().toISOString().slice(0, 10);
  if (expiryDate < today) return 'expired';
  if (stockQuantity <= 0) return 'out_of_stock';
  if (stockQuantity <= lowStockThreshold) return 'low_stock';
  return 'available';
}

export function sanitizePublicError(error: unknown, fallbackMessage = 'Request failed.'): string {
  if (!error) return fallbackMessage;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = String((error as { code?: unknown }).code);
    if (code === '23505') return 'A conflicting record already exists.';
    if (code === '23503') return 'Referenced record does not belong to this hospital or does not exist.';
    if (code === '23514') return 'One or more values violated data integrity constraints.';
    if (code === '42501') return 'You are not authorized to perform this action.';
  }
  return fallbackMessage;
}

/**
 * In-memory brute-force lockout tracker per email+IP combination.
 */
interface LoginAttemptRecord {
  failures: number;
  lockedUntil: number;
  lastAttempt: number;
}

const attemptStore = new Map<string, LoginAttemptRecord>();
const MAX_FAILURES = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;

export function getLoginAttemptKey(ip: string, email: string): string {
  return `${ip}::${email.trim().toLowerCase()}`;
}

export function isLoginLocked(key: string): { locked: boolean; retryAfterSeconds: number } {
  const rec = attemptStore.get(key);
  if (!rec) return { locked: false, retryAfterSeconds: 0 };
  const now = Date.now();
  if (rec.lockedUntil > now) {
    return { locked: true, retryAfterSeconds: Math.ceil((rec.lockedUntil - now) / 1000) };
  }
  if (now - rec.lastAttempt > WINDOW_MS) {
    attemptStore.delete(key);
  }
  return { locked: false, retryAfterSeconds: 0 };
}

export function recordLoginFailure(key: string): void {
  const now = Date.now();
  const rec = attemptStore.get(key);
  if (!rec || now - rec.lastAttempt > WINDOW_MS) {
    attemptStore.set(key, { failures: 1, lockedUntil: 0, lastAttempt: now });
    return;
  }
  const failures = rec.failures + 1;
  attemptStore.set(key, {
    failures,
    lockedUntil: failures >= MAX_FAILURES ? now + LOCKOUT_MS : 0,
    lastAttempt: now,
  });
}

export function clearLoginFailures(key: string): void {
  attemptStore.delete(key);
}

/**
 * Computes safe time slots from a doctor's weekly availability and booked appointments.
 */
export function generateAvailableSlots(
  windows: Array<{ start_time: string; end_time: string; slot_minutes: number }>,
  bookedStartTimes: Set<string>
): Array<{ start_time: string; end_time: string; available: boolean }> {
  const slots: Array<{ start_time: string; end_time: string; available: boolean }> = [];
  const toMinutes = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const toTimeStr = (mins: number) => {
    const h = String(Math.floor(mins / 60)).padStart(2, '0');
    const m = String(mins % 60).padStart(2, '0');
    return `${h}:${m}:00`;
  };

  for (const w of windows) {
    const start = toMinutes(w.start_time);
    const end = toMinutes(w.end_time);
    const step = Math.max(10, w.slot_minutes || 30);
    for (let t = start; t + step <= end; t += step) {
      const startStr = toTimeStr(t);
      const endStr = toTimeStr(t + step);
      slots.push({
        start_time: startStr.slice(0, 5),
        end_time: endStr.slice(0, 5),
        available: !bookedStartTimes.has(startStr) && !bookedStartTimes.has(startStr.slice(0, 5)),
      });
    }
  }
  return slots;
}
