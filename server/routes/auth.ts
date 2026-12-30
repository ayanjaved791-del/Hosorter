import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config, getMissingSupabaseVars, hasEnvSuperAdminOverride, isSupabaseConfigured } from '../config.ts';
import { requireAuth, requireCsrfProtection, requireSupabase, writeAuditLog } from '../middleware.ts';
import {
  clearAuthCookies,
  clearLoginFailures,
  extractJwtAal,
  getLoginAttemptKey,
  hashToken,
  isLoginLocked,
  recordLoginFailure,
  sanitizePublicError,
  setAuthCookies,
  slugifyHospitalName,
} from '../security.ts';
import {
  createAnonAuthClient,
  createRestrictedAdminClient,
  createUserScopedClient,
} from '../supabase.ts';

const router = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again shortly.' },
});

const strongPassword = z
  .string()
  .min(10, 'Password must be at least 10 characters.')
  .max(128)
  .regex(/[A-Z]/, 'Include at least one uppercase letter.')
  .regex(/[a-z]/, 'Include at least one lowercase letter.')
  .regex(/[0-9]/, 'Include at least one number.');

// Public system readiness check (never reveals secrets)
router.get('/system/status', async (_req, res) => {
  const configured = isSupabaseConfigured();
  if (!configured) {
    res.json({
      supabaseConfigured: false,
      missingVars: getMissingSupabaseVars(),
      bootstrapRequired: false,
      paddleEnabled: false,
      cookieSameSiteMode: config.cookieSameSiteMode,
    });
    return;
  }

  try {
    const admin = createRestrictedAdminClient();
    const { count, error } = await admin
      .from('platform_admins')
      .select('user_id', { count: 'exact', head: true })
      .eq('is_active', true);

    if (error) {
      res.json({
        supabaseConfigured: true,
        schemaReady: false,
        bootstrapRequired: false,
        paddleEnabled: config.paddleEnabled,
        message: 'Supabase connected, but database migrations have not been applied yet.',
      });
      return;
    }

    res.json({
      supabaseConfigured: true,
      schemaReady: true,
      bootstrapRequired: (count ?? 0) === 0 && !hasEnvSuperAdminOverride(),
      paddleEnabled: config.paddleEnabled,
    });
  } catch {
    res.json({
      supabaseConfigured: true,
      schemaReady: false,
      bootstrapRequired: false,
      paddleEnabled: config.paddleEnabled,
    });
  }
});

// One-time first-run Super Admin setup (permanently locked once claimed or env-configured)
router.post('/auth/bootstrap-super-admin', authLimiter, requireSupabase, requireCsrfProtection, async (req, res) => {
  if (hasEnvSuperAdminOverride()) {
    res.status(403).json({
      error: 'Super Admin setup is locked because server admin credentials are configured via environment secrets.',
    });
    return;
  }

  const schema = z
    .object({
      fullName: z.string().trim().min(2).max(120),
      email: z.string().trim().email().max(180),
      password: strongPassword,
    })
    .strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup input.' });
    return;
  }

  try {
    const admin = createRestrictedAdminClient();
    const { count } = await admin
      .from('platform_admins')
      .select('user_id', { count: 'exact', head: true })
      .eq('is_active', true);

    if ((count ?? 0) > 0) {
      res.status(409).json({ error: 'Super Admin has already been initialized. Setup is permanently locked.' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName },
    });

    if (createErr || !created.user) {
      res.status(400).json({ error: createErr?.message || 'Unable to create Super Admin account.' });
      return;
    }

    await admin.from('profiles').upsert({
      id: created.user.id,
      email,
      full_name: parsed.data.fullName,
      email_verified_at: new Date().toISOString(),
    });

    await admin.from('platform_admins').insert({
      user_id: created.user.id,
      is_active: true,
      mfa_enforced: true,
      notes: 'First-run platform owner claim',
    });

    // Sign in via Supabase Auth to issue genuine session cookies
    const anon = createAnonAuthClient();
    const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({
      email,
      password: parsed.data.password,
    });

    if (signInErr || !signInData.session) {
      res.status(201).json({
        ok: true,
        message: 'Super Admin created. Please sign in and enroll TOTP MFA.',
      });
      return;
    }

    setAuthCookies(res, signInData.session.access_token, signInData.session.refresh_token);

    await writeAuditLog({
      actorId: created.user.id,
      action: 'super_admin.bootstrapped',
      resourceType: 'platform',
      resourceId: created.user.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { email },
    });

    res.status(201).json({
      ok: true,
      aal: extractJwtAal(signInData.session.access_token),
      mfaEnrollmentRequired: true,
      user: {
        id: created.user.id,
        email,
        fullName: parsed.data.fullName,
        isSuperAdmin: true,
      },
    });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Super Admin setup failed.') });
  }
});

// Manual Email/Password Login via Supabase Auth (NO social login)
router.post('/auth/login', authLimiter, requireSupabase, requireCsrfProtection, async (req, res) => {
  const schema = z
    .object({
      email: z.string().trim().email().max(180),
      password: z.string().min(1).max(128),
    })
    .strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid email and password.' });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const attemptKey = getLoginAttemptKey(req.ip || 'unknown', email);
  const lockState = isLoginLocked(attemptKey);
  if (lockState.locked) {
    res.status(429).json({
      error: `Account temporarily locked after repeated failed attempts. Retry in ${lockState.retryAfterSeconds}s.`,
    });
    return;
  }

  try {
    const anon = createAnonAuthClient();
    const { data, error } = await anon.auth.signInWithPassword({
      email,
      password: parsed.data.password,
    });

    if (error || !data.session || !data.user) {
      recordLoginFailure(attemptKey);
      await writeAuditLog({
        actorId: null,
        action: 'auth.login_failed',
        resourceType: 'session',
        requestId: req.requestId,
        ipAddress: req.ip,
        outcome: 'failure',
        metadata: { email },
      });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    clearLoginFailures(attemptKey);
    const accessToken = data.session.access_token;
    const refreshToken = data.session.refresh_token;
    const aal = extractJwtAal(accessToken);

    const userClient = createUserScopedClient(accessToken);

    // Ensure profile row exists
    const { data: profile } = await userClient
      .from('profiles')
      .select('id, email, full_name, is_active')
      .eq('id', data.user.id)
      .maybeSingle();

    if (profile && !profile.is_active) {
      await userClient.auth.signOut();
      res.status(403).json({ error: 'Your account has been deactivated.' });
      return;
    }

    const { data: adminRow } = await userClient
      .from('platform_admins')
      .select('user_id, is_active, mfa_enforced')
      .eq('user_id', data.user.id)
      .maybeSingle();

    const { data: factorsData } = await userClient.auth.mfa.listFactors();
    const verifiedTotp = (factorsData?.totp || []).filter((f) => f.status === 'verified');

    setAuthCookies(res, accessToken, refreshToken);

    await writeAuditLog({
      actorId: data.user.id,
      action: 'auth.login',
      resourceType: 'session',
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { aal, isSuperAdmin: Boolean(adminRow?.is_active) },
      userClient,
    });

    res.json({
      ok: true,
      aal,
      isSuperAdmin: Boolean(adminRow?.is_active),
      mfaRequired: Boolean(adminRow?.is_active && adminRow.mfa_enforced && aal !== 'aal2'),
      hasVerifiedMfa: verifiedTotp.length > 0,
      mfaFactorId: verifiedTotp[0]?.id || null,
      user: {
        id: data.user.id,
        email,
        fullName: profile?.full_name || data.user.user_metadata?.full_name || email,
      },
    });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Sign-in failed.') });
  }
});

// Patient Global Account Self-Registration (Supabase Auth email/password)
router.post('/auth/register-patient', authLimiter, requireSupabase, requireCsrfProtection, async (req, res) => {
  const schema = z
    .object({
      fullName: z.string().trim().min(2).max(120),
      email: z.string().trim().email().max(180),
      phone: z.string().trim().max(32).optional(),
      password: strongPassword,
    })
    .strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
    return;
  }

  try {
    const email = parsed.data.email.toLowerCase();
    const anon = createAnonAuthClient();
    const { data, error } = await anon.auth.signUp({
      email,
      password: parsed.data.password,
      options: {
        data: { full_name: parsed.data.fullName },
        emailRedirectTo: config.appUrl || undefined,
      },
    });

    if (error || !data.user) {
      res.status(400).json({ error: error?.message || 'Unable to register account.' });
      return;
    }

    // Create initial profile row using narrowly scoped admin client (user may not have session before email confirm)
    const admin = createRestrictedAdminClient();
    await admin.from('profiles').upsert({
      id: data.user.id,
      email,
      full_name: parsed.data.fullName,
      phone: parsed.data.phone || null,
      email_verified_at: data.user.email_confirmed_at || null,
    });

    if (data.session) {
      setAuthCookies(res, data.session.access_token, data.session.refresh_token);
    }

    await writeAuditLog({
      actorId: data.user.id,
      action: 'auth.patient_registered',
      resourceType: 'profile',
      resourceId: data.user.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { email, emailVerificationPending: !data.session },
    });

    res.status(201).json({
      ok: true,
      emailVerificationRequired: !data.session,
      message: data.session
        ? 'Account created. You can now connect to hospitals and book appointments.'
        : 'Account created. Please check your email to verify your address before signing in.',
    });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Registration failed.') });
  }
});

// Hospital Self-Registration (atomic hospital + settings + 7-day trial + receptionist admin)
router.post('/auth/register-hospital', authLimiter, requireSupabase, requireCsrfProtection, async (req, res) => {
  const schema = z
    .object({
      hospitalName: z.string().trim().min(2).max(160),
      hospitalEmail: z.string().trim().email().max(180),
      contactNumber: z.string().trim().min(5).max(32),
      address: z.string().trim().min(4).max(240),
      city: z.string().trim().min(2).max(100),
      country: z.string().trim().min(2).max(100),
      adminFullName: z.string().trim().min(2).max(120),
      adminEmail: z.string().trim().email().max(180),
      password: strongPassword,
    })
    .strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid hospital registration details.' });
    return;
  }

  try {
    const adminClient = createRestrictedAdminClient();
    const adminEmail = parsed.data.adminEmail.toLowerCase();
    const hospitalEmail = parsed.data.hospitalEmail.toLowerCase();

    // Prevent duplicate hospital registration by email
    const { data: existingHosp } = await adminClient
      .from('hospitals')
      .select('id')
      .eq('email', hospitalEmail)
      .is('deleted_at', null)
      .maybeSingle();

    if (existingHosp) {
      res.status(409).json({ error: 'A hospital with this email is already registered.' });
      return;
    }

    const anon = createAnonAuthClient();
    const { data: signUpData, error: signUpErr } = await anon.auth.signUp({
      email: adminEmail,
      password: parsed.data.password,
      options: {
        data: { full_name: parsed.data.adminFullName },
        emailRedirectTo: config.appUrl || undefined,
      },
    });

    if (signUpErr || !signUpData.user) {
      res.status(400).json({ error: signUpErr?.message || 'Unable to create administrator account.' });
      return;
    }

    await adminClient.from('profiles').upsert({
      id: signUpData.user.id,
      email: adminEmail,
      full_name: parsed.data.adminFullName,
      email_verified_at: signUpData.user.email_confirmed_at || null,
    });

    const slug = slugifyHospitalName(parsed.data.hospitalName);
    const { data: hospitalId, error: rpcErr } = await adminClient.rpc('register_hospital_atomic', {
      p_owner_user_id: signUpData.user.id,
      p_name: parsed.data.hospitalName,
      p_slug: slug,
      p_email: hospitalEmail,
      p_contact_number: parsed.data.contactNumber,
      p_address: parsed.data.address,
      p_city: parsed.data.city,
      p_country: parsed.data.country,
    });

    if (rpcErr || !hospitalId) {
      res.status(500).json({ error: sanitizePublicError(rpcErr, 'Failed to initialize hospital workspace.') });
      return;
    }

    if (signUpData.session) {
      setAuthCookies(res, signUpData.session.access_token, signUpData.session.refresh_token);
    }

    res.status(201).json({
      ok: true,
      hospitalId,
      emailVerificationRequired: !signUpData.session,
      message: signUpData.session
        ? 'Hospital registered with a 7-day free trial.'
        : 'Hospital registered with a 7-day free trial. Verify your email address before signing in.',
    });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Hospital registration failed.') });
  }
});

// Forgot password email via Supabase Auth
router.post('/auth/forgot-password', authLimiter, requireSupabase, requireCsrfProtection, async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email().max(180) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  const anon = createAnonAuthClient();
  await anon.auth.resetPasswordForEmail(parsed.data.email.toLowerCase(), {
    redirectTo: config.appUrl || undefined,
  });
  // Always return generic response to prevent account enumeration
  res.json({
    ok: true,
    message: 'If an account matches that email address, a password reset link has been sent.',
  });
});

// Current authenticated session info
router.get('/auth/me', requireSupabase, requireAuth, async (req, res) => {
  const auth = req.auth!;
  const { data: factorsData } = await auth.userClient.auth.mfa.listFactors();
  const totpFactors = (factorsData?.totp || []).map((f) => ({
    id: f.id,
    friendlyName: f.friendly_name,
    status: f.status,
  }));

  res.json({
    user: {
      id: auth.userId,
      email: auth.email,
      fullName: auth.fullName,
    },
    aal: auth.aal,
    isSuperAdmin: auth.isSuperAdmin,
    superAdminMfaEnforced: auth.superAdminMfaEnforced,
    mfaRequired: auth.isSuperAdmin && auth.superAdminMfaEnforced && auth.aal !== 'aal2',
    totpFactors,
    memberships: auth.memberships,
  });
});

// Logout & session revocation (local or global across all devices)
router.post('/auth/logout', requireSupabase, requireCsrfProtection, requireAuth, async (req, res) => {
  const auth = req.auth!;
  const allDevices = req.query.all === 'true';

  await writeAuditLog({
    actorId: auth.userId,
    action: allDevices ? 'auth.logout_all_devices' : 'auth.logout',
    resourceType: 'session',
    requestId: req.requestId,
    ipAddress: req.ip,
    userClient: auth.userClient,
  });

  try {
    await auth.userClient.auth.signOut({ scope: allDevices ? 'global' : 'local' });
  } catch {
    // Proceed to clear cookies even if upstream session was already revoked
  }

  clearAuthCookies(res);
  res.json({ ok: true });
});

// Enroll TOTP MFA via Supabase Auth
router.post('/auth/mfa/enroll', authLimiter, requireSupabase, requireCsrfProtection, requireAuth, async (req, res) => {
  const auth = req.auth!;
  const schema = z.object({ friendlyName: z.string().trim().min(2).max(60).optional() }).strict();
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid MFA label.' });
    return;
  }

  const { data, error } = await auth.userClient.auth.mfa.enroll({
    factorType: 'totp',
    friendlyName: parsed.data.friendlyName || 'Hosorter Authenticator',
  });

  if (error || !data) {
    res.status(400).json({ error: error?.message || 'Unable to enroll TOTP authenticator.' });
    return;
  }

  res.json({
    factorId: data.id,
    qrCode: data.totp.qr_code,
    secret: data.totp.secret,
    uri: data.totp.uri,
  });
});

// Challenge & Verify TOTP MFA (upgrades session JWT to aal2!)
router.post('/auth/mfa/verify', authLimiter, requireSupabase, requireCsrfProtection, requireAuth, async (req, res) => {
  const auth = req.auth!;
  const schema = z
    .object({
      factorId: z.string().uuid(),
      code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit authenticator code.'),
    })
    .strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification code.' });
    return;
  }

  const { data: challenge, error: chErr } = await auth.userClient.auth.mfa.challenge({
    factorId: parsed.data.factorId,
  });

  if (chErr || !challenge) {
    res.status(400).json({ error: chErr?.message || 'MFA challenge failed.' });
    return;
  }

  const { data: verified, error: vErr } = await auth.userClient.auth.mfa.verify({
    factorId: parsed.data.factorId,
    challengeId: challenge.id,
    code: parsed.data.code,
  });

  if (vErr || !verified?.access_token) {
    await writeAuditLog({
      actorId: auth.userId,
      action: 'auth.mfa_failed',
      resourceType: 'mfa',
      requestId: req.requestId,
      ipAddress: req.ip,
      outcome: 'failure',
      userClient: auth.userClient,
    });
    res.status(401).json({ error: 'Invalid or expired authenticator code.' });
    return;
  }

  setAuthCookies(res, verified.access_token, verified.refresh_token);

  await writeAuditLog({
    actorId: auth.userId,
    action: 'auth.mfa_verified',
    resourceType: 'mfa',
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: { aal: extractJwtAal(verified.access_token) },
    userClient: createUserScopedClient(verified.access_token),
  });

  res.json({
    ok: true,
    aal: extractJwtAal(verified.access_token),
  });
});

// Preview staff invitation (safe metadata only — does not expose hospital data)
router.get('/invitations/preview', authLimiter, requireSupabase, async (req, res) => {
  const token = String(req.query.token || '').trim();
  if (token.length < 20) {
    res.status(400).json({ error: 'Invalid invitation token.' });
    return;
  }

  const tokenHash = hashToken(token);
  const admin = createRestrictedAdminClient();
  const { data: invite } = await admin
    .from('staff_invitations')
    .select('id, email, full_name, role_code, expires_at, used_at, revoked_at, hospitals(name)')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (!invite || invite.revoked_at || invite.used_at || new Date(invite.expires_at) <= new Date()) {
    res.status(410).json({ error: 'This invitation link is invalid, expired, or has already been used.' });
    return;
  }

  res.json({
    valid: true,
    email: invite.email,
    fullName: invite.full_name,
    roleCode: invite.role_code,
    hospitalName: (invite as any).hospitals?.name || 'Hospital',
    expiresAt: invite.expires_at,
  });
});

// Accept single-use staff invitation (creates Supabase Auth account with user-chosen password)
router.post('/invitations/accept', authLimiter, requireSupabase, requireCsrfProtection, async (req, res) => {
  const schema = z
    .object({
      token: z.string().trim().min(20).max(200),
      password: strongPassword,
    })
    .strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invitation acceptance.' });
    return;
  }

  try {
    const tokenHash = hashToken(parsed.data.token);
    const admin = createRestrictedAdminClient();

    const { data: invite } = await admin
      .from('staff_invitations')
      .select('id, hospital_id, email, full_name, role_code, department_id, expires_at, used_at, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (!invite || invite.revoked_at || invite.used_at || new Date(invite.expires_at) <= new Date()) {
      res.status(410).json({ error: 'Invitation is invalid, expired, or has already been used.' });
      return;
    }

    // Atomically mark invitation consumed FIRST to prevent concurrent double-acceptance race conditions
    const { data: claimed, error: claimErr } = await admin
      .from('staff_invitations')
      .update({ used_at: new Date().toISOString() })
      .eq('id', invite.id)
      .is('used_at', null)
      .is('revoked_at', null)
      .gt('expires_at', new Date().toISOString())
      .select('id')
      .maybeSingle();

    if (claimErr || !claimed) {
      res.status(410).json({ error: 'Invitation has already been consumed or expired.' });
      return;
    }

    // Create auth user (never stores plaintext password anywhere in Hosorter DB)
    const { data: userRes, error: createErr } = await admin.auth.admin.createUser({
      email: invite.email.toLowerCase(),
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: invite.full_name },
    });

    let userId = userRes?.user?.id;
    if (createErr || !userId) {
      // Revert consumption flag if account creation failed unexpectedly
      await admin.from('staff_invitations').update({ used_at: null }).eq('id', invite.id);
      res.status(400).json({ error: createErr?.message || 'Unable to establish account for invitation.' });
      return;
    }

    await admin.from('profiles').upsert({
      id: userId,
      email: invite.email.toLowerCase(),
      full_name: invite.full_name,
      email_verified_at: new Date().toISOString(),
    });

    await admin.from('hospital_memberships').upsert({
      hospital_id: invite.hospital_id,
      user_id: userId,
      role_code: invite.role_code,
      is_active: true,
    });

    if (invite.role_code === 'doctor') {
      await admin.from('doctor_profiles').upsert({
        hospital_id: invite.hospital_id,
        user_id: userId,
        department_id: invite.department_id,
        full_name: invite.full_name,
      });
    } else if (invite.role_code === 'pharmacist') {
      await admin.from('pharmacist_profiles').upsert({
        hospital_id: invite.hospital_id,
        user_id: userId,
        full_name: invite.full_name,
      });
    }

    await admin.from('staff_invitations').update({ accepted_by: userId }).eq('id', invite.id);

    await writeAuditLog({
      actorId: userId,
      hospitalId: invite.hospital_id,
      action: 'staff_invitation.accepted',
      resourceType: 'staff_invitation',
      resourceId: invite.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { role: invite.role_code, email: invite.email },
    });

    res.status(201).json({
      ok: true,
      message: 'Invitation accepted. Please sign in with your email and new password.',
    });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to accept invitation.') });
  }
});

export default router;
