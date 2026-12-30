import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured, getMissingSupabaseVars } from './config.ts';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  clearAuthCookies,
  extractJwtAal,
  isCsrfRequestValid,
  setAuthCookies,
} from './security.ts';
import {
  createAnonAuthClient,
  createRestrictedAdminClient,
  createUserScopedClient,
} from './supabase.ts';

export type HospitalRole = 'receptionist' | 'doctor' | 'pharmacist' | 'patient';

export interface VerifiedMembership {
  id: string;
  hospital_id: string;
  hospital_name: string;
  hospital_status: string;
  role_code: HospitalRole;
  is_active: boolean;
}

export interface AuthContext {
  userId: string;
  email: string;
  fullName: string;
  accessToken: string;
  aal: 'aal1' | 'aal2';
  isSuperAdmin: boolean;
  superAdminMfaEnforced: boolean;
  memberships: VerifiedMembership[];
  userClient: SupabaseClient;
  activeHospitalId?: string;
  activeRole?: HospitalRole;
  activeHospitalStatus?: string;
}

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      auth?: AuthContext;
    }
  }
}

export function attachCorrelationId(req: Request, res: Response, next: NextFunction): void {
  const id = crypto.randomUUID();
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  next();
}

export function requireCsrfProtection(req: Request, res: Response, next: NextFunction): void {
  if (!isCsrfRequestValid(req)) {
    res.status(403).json({
      error: 'CSRF verification failed. Include a valid Origin or X-Requested-With header.',
    });
    return;
  }
  next();
}

export function requireSupabase(req: Request, res: Response, next: NextFunction): void {
  if (!isSupabaseConfigured()) {
    res.status(503).json({
      code: 'SUPABASE_NOT_CONFIGURED',
      error: 'External Supabase credentials are not configured yet.',
      missing: getMissingSupabaseVars(),
    });
    return;
  }
  next();
}

/**
 * Append-only audit log writer. Uses the user's scoped client when authenticated
 * and falls back to restricted admin client ONLY for unauthenticated security events
 * (e.g., failed login attempts, blocked unauthenticated calls).
 */
export async function writeAuditLog(params: {
  actorId?: string | null;
  hospitalId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string;
  ipAddress?: string;
  outcome?: 'success' | 'denied' | 'failure';
  metadata?: Record<string, unknown>;
  userClient?: SupabaseClient;
}): Promise<void> {
  if (!isSupabaseConfigured()) return;
  try {
    const safeMetadata = { ...(params.metadata || {}) };
    delete (safeMetadata as Record<string, unknown>).password;
    delete (safeMetadata as Record<string, unknown>).token;
    delete (safeMetadata as Record<string, unknown>).access_token;
    delete (safeMetadata as Record<string, unknown>).refresh_token;

    const payload = {
      actor_id: params.actorId ?? null,
      hospital_id: params.hospitalId ?? null,
      action: params.action,
      resource_type: params.resourceType,
      resource_id: params.resourceId ?? null,
      request_id: params.requestId ?? null,
      ip_address: params.ipAddress ?? null,
      outcome: params.outcome ?? 'success',
      metadata: safeMetadata,
    };

    const client =
      params.userClient && params.actorId
        ? params.userClient
        : createRestrictedAdminClient();

    const { error } = await client.from('audit_logs').insert(payload);
    if (error && params.userClient) {
      // Fallback strictly for system-level logging if RLS blocks a denied event
      await createRestrictedAdminClient().from('audit_logs').insert(payload);
    }
  } catch (err) {
    console.error('[AuditLog] Failed to record audit entry:', (err as Error).message);
  }
}

/**
 * Core authentication middleware:
 * - Reads HttpOnly access/refresh cookies (or Authorization Bearer header)
 * - Verifies JWT cryptographically with Supabase Auth (never trusts decoded claims alone)
 * - Rotates expired access token seamlessly using refresh token cookie
 * - Loads verified profile, isolated platform_admins status, and active hospital memberships
 * - Attaches a JWT-scoped Supabase client so ALL downstream queries enforce RLS
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.get('authorization');
    let accessToken =
      authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : req.cookies?.[ACCESS_COOKIE];
    const refreshToken = req.cookies?.[REFRESH_COOKIE];

    if (!accessToken && !refreshToken) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const anonClient = createAnonAuthClient();
    let verifiedUser: { id: string; email?: string } | null = null;

    if (accessToken) {
      const { data, error } = await anonClient.auth.getUser(accessToken);
      if (!error && data.user) {
        verifiedUser = { id: data.user.id, email: data.user.email };
      }
    }

    // Attempt secure token rotation if access token is missing/expired and refresh token exists
    if (!verifiedUser && refreshToken) {
      const { data: refreshed, error: refreshError } = await anonClient.auth.refreshSession({
        refresh_token: refreshToken,
      });
      if (!refreshError && refreshed.session && refreshed.user) {
        accessToken = refreshed.session.access_token;
        verifiedUser = { id: refreshed.user.id, email: refreshed.user.email };
        setAuthCookies(res, refreshed.session.access_token, refreshed.session.refresh_token);
      }
    }

    if (!verifiedUser || !accessToken) {
      clearAuthCookies(res);
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }

    const userClient = createUserScopedClient(accessToken);
    const aal = extractJwtAal(accessToken);

    // Load user profile strictly via user-scoped JWT client (RLS enforced)
    const { data: profile, error: profileErr } = await userClient
      .from('profiles')
      .select('id, email, full_name, is_active')
      .eq('id', verifiedUser.id)
      .maybeSingle();

    if (profileErr || !profile) {
      res.status(403).json({ error: 'Account profile not found or inaccessible.' });
      return;
    }

    if (!profile.is_active) {
      clearAuthCookies(res);
      res.status(403).json({ error: 'Your account has been deactivated.' });
      return;
    }

    // Check isolated platform_admins table (user can read only their own row via RLS)
    const { data: adminRow } = await userClient
      .from('platform_admins')
      .select('user_id, is_active, mfa_enforced')
      .eq('user_id', verifiedUser.id)
      .maybeSingle();

    // Load active memberships with hospital info via RLS-enforced client
    const { data: rawMemberships } = await userClient
      .from('hospital_memberships')
      .select('id, hospital_id, role_code, is_active, hospitals(name, status, deleted_at)')
      .eq('user_id', verifiedUser.id)
      .eq('is_active', true);

    const memberships: VerifiedMembership[] = (rawMemberships || [])
      .filter((m: any) => !m.hospitals?.deleted_at)
      .map((m: any) => ({
        id: m.id,
        hospital_id: m.hospital_id,
        hospital_name: m.hospitals?.name || 'Hospital',
        hospital_status: m.hospitals?.status || 'active',
        role_code: m.role_code as HospitalRole,
        is_active: m.is_active,
      }));

    req.auth = {
      userId: verifiedUser.id,
      email: profile.email || verifiedUser.email || '',
      fullName: profile.full_name,
      accessToken,
      aal,
      isSuperAdmin: Boolean(adminRow?.is_active),
      superAdminMfaEnforced: adminRow ? Boolean(adminRow.mfa_enforced) : true,
      memberships,
      userClient,
    };

    next();
  } catch (err) {
    console.error('[Auth] Verification failed:', (err as Error).message);
    res.status(500).json({ error: 'Authentication verification failed.' });
  }
}

/**
 * Separate Super Admin privilege gate:
 * Requires verified platform_admins membership AND Supabase Auth TOTP MFA (aal2).
 */
export async function requireSuperAdminAal2(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  if (!req.auth.isSuperAdmin) {
    await writeAuditLog({
      actorId: req.auth.userId,
      action: 'super_admin.access_denied',
      resourceType: 'platform',
      requestId: req.requestId,
      ipAddress: req.ip,
      outcome: 'denied',
      userClient: req.auth.userClient,
    });
    res.status(403).json({ error: 'Forbidden: Super Admin privileges required.' });
    return;
  }

  if (req.auth.superAdminMfaEnforced && req.auth.aal !== 'aal2') {
    await writeAuditLog({
      actorId: req.auth.userId,
      action: 'super_admin.mfa_required',
      resourceType: 'platform',
      requestId: req.requestId,
      ipAddress: req.ip,
      outcome: 'denied',
      userClient: req.auth.userClient,
    });
    res.status(403).json({
      code: 'MFA_REQUIRED',
      error: 'Super Admin multi-factor authentication (TOTP aal2) is required.',
    });
    return;
  }

  next();
}

/**
 * 6-Step Hospital Membership & Role Guard:
 * 1. Authenticated identity (requireAuth)
 * 2. Active account status (requireAuth)
 * 3. Active hospital membership matching server-verified x-hospital-id header
 * 4. Assigned role check (never trusts frontend role strings)
 * 5. Suspension enforcement (blocks mutations when suspended while preserving authorized reads)
 * 6. Downstream routes verify resource ownership + RLS enforces DB-level tenant isolation
 */
export function requireHospitalRole(
  allowedRoles: HospitalRole[],
  options?: { allowSuspendedRead?: boolean }
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const requestedHospitalId = (
      req.get('x-hospital-id') ||
      (req.params.hospitalId as string | undefined) ||
      ''
    ).trim();

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(requestedHospitalId)) {
      res.status(400).json({ error: 'A valid active hospital context is required.' });
      return;
    }

    // Verify membership exclusively against database-verified memberships
    const match = req.auth.memberships.find(
      (m) =>
        m.hospital_id === requestedHospitalId &&
        m.is_active &&
        allowedRoles.includes(m.role_code)
    );

    if (!match) {
      await writeAuditLog({
        actorId: req.auth.userId,
        hospitalId: requestedHospitalId,
        action: 'tenant.access_denied',
        resourceType: 'hospital',
        resourceId: requestedHospitalId,
        requestId: req.requestId,
        ipAddress: req.ip,
        outcome: 'denied',
        metadata: { path: req.path, requiredRoles: allowedRoles },
        userClient: req.auth.userClient,
      });
      res.status(403).json({
        error: 'Forbidden: You do not have the required membership or role for this hospital.',
      });
      return;
    }

    // Enforce hospital suspension overrides on non-read operations
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (match.hospital_status === 'suspended' && !(isRead && options?.allowSuspendedRead)) {
      res.status(403).json({
        code: 'HOSPITAL_SUSPENDED',
        error:
          'This hospital account is currently suspended. Contact platform support. Authorized read-only record export remains available.',
      });
      return;
    }

    req.auth.activeHospitalId = match.hospital_id;
    req.auth.activeRole = match.role_code;
    req.auth.activeHospitalStatus = match.hospital_status;
    next();
  };
}
