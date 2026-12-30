import { Router } from 'express';
import { z } from 'zod';
import {
  requireAuth,
  requireCsrfProtection,
  requireSuperAdminAal2,
  requireSupabase,
  writeAuditLog,
} from '../middleware.ts';
import { sanitizePublicError, slugifyHospitalName } from '../security.ts';
import { createRestrictedAdminClient } from '../supabase.ts';

const router = Router();

// ALL Super Admin routes require verified Supabase Auth + isolated platform_admins + TOTP aal2!
router.use(requireSupabase, requireAuth, requireSuperAdminAal2);

router.get('/overview', async (_req, res) => {
  try {
    const admin = createRestrictedAdminClient();

    const [{ data: hospitals }, { data: subs }, { data: plans }, { data: payments }, { count: auditCount }] =
      await Promise.all([
        admin.from('hospitals').select('id, status, created_at, deleted_at').is('deleted_at', null),
        admin.from('subscriptions').select('hospital_id, status, trial_ends_at, plan_id'),
        admin.from('subscription_plans').select('id, name, monthly_price_cents'),
        admin.from('payments').select('amount_cents, status, created_at'),
        admin.from('audit_logs').select('id', { count: 'exact', head: true }),
      ]);

    const hList = hospitals || [];
    const sList = subs || [];
    const planPrice = new Map<string, number>((plans || []).map((p) => [p.id, p.monthly_price_cents]));

    const now = new Date();
    const totalHospitals = hList.length;
    const activeHospitals = hList.filter((h) => h.status === 'active').length;
    const suspendedHospitals = hList.filter((h) => h.status === 'suspended').length;
    const trialHospitals = sList.filter((s) => s.status === 'trial' && new Date(s.trial_ends_at) > now).length;
    const expiredTrials = sList.filter((s) => s.status === 'trial' && new Date(s.trial_ends_at) <= now).length;
    const activeSubscriptions = sList.filter((s) => s.status === 'active').length;
    const mrrCents = sList
      .filter((s) => s.status === 'active')
      .reduce((acc, s) => acc + (planPrice.get(s.plan_id) || 0), 0);

    const statusDistribution = [
      { status: 'Trial', count: trialHospitals },
      { status: 'Active', count: activeHospitals },
      { status: 'Past Due', count: hList.filter((h) => h.status === 'past_due').length },
      { status: 'Grace', count: hList.filter((h) => h.status === 'grace_period').length },
      { status: 'Suspended', count: suspendedHospitals },
      { status: 'Expired', count: expiredTrials },
    ];

    const recordedPaymentsCents = (payments || [])
      .filter((p) => p.status === 'recorded')
      .reduce((acc, p) => acc + p.amount_cents, 0);

    res.json({
      totalHospitals,
      activeHospitals,
      suspendedHospitals,
      trialHospitals,
      expiredTrials,
      activeSubscriptions,
      mrrCents,
      recordedPaymentsCents,
      auditLogCount: auditCount ?? 0,
      statusDistribution,
    });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to load platform overview.') });
  }
});

router.get('/hospitals', async (req, res) => {
  try {
    const admin = createRestrictedAdminClient();
    const search = String(req.query.search || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || '').trim();

    let query = admin
      .from('hospitals')
      .select('*, subscriptions(id, status, trial_ends_at, current_period_end, plan_id, subscription_plans(name, monthly_price_cents))')
      .is('deleted_at', null)
      .order('created_at', { ascending: false });

    if (statusFilter && statusFilter !== 'all') {
      query = query.eq('status', statusFilter);
    }

    const { data, error } = await query;
    if (error) throw error;

    const filtered = (data || []).filter((h: any) =>
      !search ||
      h.name.toLowerCase().includes(search) ||
      h.email.toLowerCase().includes(search) ||
      h.city.toLowerCase().includes(search)
    );

    res.json({ hospitals: filtered });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to fetch hospitals.') });
  }
});

router.post('/hospitals', requireCsrfProtection, async (req, res) => {
  const schema = z
    .object({
      name: z.string().trim().min(2).max(160),
      email: z.string().trim().email().max(180),
      contactNumber: z.string().trim().min(5).max(32),
      address: z.string().trim().min(4).max(240),
      city: z.string().trim().min(2).max(100),
      country: z.string().trim().min(2).max(100),
      adminFullName: z.string().trim().min(2).max(120),
      adminEmail: z.string().trim().email().max(180),
      temporaryPassword: z.string().min(10).max(128),
    })
    .strict();

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid hospital details.' });
    return;
  }

  try {
    const admin = createRestrictedAdminClient();
    const { data: createdUser, error: userErr } = await admin.auth.admin.createUser({
      email: parsed.data.adminEmail.toLowerCase(),
      password: parsed.data.temporaryPassword,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.adminFullName },
    });

    if (userErr || !createdUser.user) {
      res.status(400).json({ error: userErr?.message || 'Unable to create hospital administrator.' });
      return;
    }

    await admin.from('profiles').upsert({
      id: createdUser.user.id,
      email: parsed.data.adminEmail.toLowerCase(),
      full_name: parsed.data.adminFullName,
      email_verified_at: new Date().toISOString(),
    });

    const { data: hospitalId, error: rpcErr } = await admin.rpc('register_hospital_atomic', {
      p_owner_user_id: createdUser.user.id,
      p_name: parsed.data.name,
      p_slug: slugifyHospitalName(parsed.data.name),
      p_email: parsed.data.email.toLowerCase(),
      p_contact_number: parsed.data.contactNumber,
      p_address: parsed.data.address,
      p_city: parsed.data.city,
      p_country: parsed.data.country,
    });

    if (rpcErr) throw rpcErr;

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId,
      action: 'super_admin.hospital_created',
      resourceType: 'hospital',
      resourceId: hospitalId,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { name: parsed.data.name },
    });

    res.status(201).json({ ok: true, hospitalId });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to register hospital.') });
  }
});

router.post('/hospitals/:hospitalId/suspend', requireCsrfProtection, async (req, res) => {
  const hospitalId = String(req.params.hospitalId);
  const parsed = z.object({ reason: z.string().trim().min(3).max(300) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a suspension reason.' });
    return;
  }

  try {
    const admin = createRestrictedAdminClient();
    await admin
      .from('hospitals')
      .update({
        status: 'suspended',
        suspended_reason: parsed.data.reason,
        suspended_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', hospitalId);

    await admin
      .from('subscriptions')
      .update({ status: 'suspended', updated_at: new Date().toISOString() })
      .eq('hospital_id', hospitalId);

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId,
      action: 'super_admin.hospital_suspended',
      resourceType: 'hospital',
      resourceId: hospitalId,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { reason: parsed.data.reason },
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to suspend hospital.') });
  }
});

router.post('/hospitals/:hospitalId/reactivate', requireCsrfProtection, async (req, res) => {
  const hospitalId = String(req.params.hospitalId);
  try {
    const admin = createRestrictedAdminClient();
    await admin
      .from('hospitals')
      .update({
        status: 'active',
        suspended_reason: null,
        suspended_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', hospitalId);

    await admin
      .from('subscriptions')
      .update({ status: 'active', updated_at: new Date().toISOString() })
      .eq('hospital_id', hospitalId);

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId,
      action: 'super_admin.hospital_reactivated',
      resourceType: 'hospital',
      resourceId: hospitalId,
      requestId: req.requestId,
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to reactivate hospital.') });
  }
});

router.post('/hospitals/:hospitalId/extend-trial', requireCsrfProtection, async (req, res) => {
  const hospitalId = String(req.params.hospitalId);
  const parsed = z.object({ days: z.number().int().min(1).max(90) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Specify between 1 and 90 days.' });
    return;
  }

  try {
    const admin = createRestrictedAdminClient();
    const { data: sub } = await admin
      .from('subscriptions')
      .select('id, trial_ends_at')
      .eq('hospital_id', hospitalId)
      .maybeSingle();

    if (!sub) {
      res.status(404).json({ error: 'Subscription not found.' });
      return;
    }

    const base = new Date(sub.trial_ends_at) > new Date() ? new Date(sub.trial_ends_at) : new Date();
    base.setDate(base.getDate() + parsed.data.days);

    await admin
      .from('subscriptions')
      .update({ status: 'trial', trial_ends_at: base.toISOString(), updated_at: new Date().toISOString() })
      .eq('id', sub.id);

    await admin
      .from('hospitals')
      .update({ status: 'trial', updated_at: new Date().toISOString() })
      .eq('id', hospitalId);

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId,
      action: 'super_admin.trial_extended',
      resourceType: 'subscription',
      resourceId: sub.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { addedDays: parsed.data.days, newTrialEndsAt: base.toISOString() },
    });

    res.json({ ok: true, trialEndsAt: base.toISOString() });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to extend trial.') });
  }
});

router.post('/hospitals/:hospitalId/change-plan', requireCsrfProtection, async (req, res) => {
  const hospitalId = String(req.params.hospitalId);
  const parsed = z
    .object({
      planId: z.string().uuid(),
      status: z.enum(['trial', 'active', 'past_due', 'grace_period', 'suspended', 'cancelled', 'expired']).optional(),
    })
    .strict()
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Select a valid subscription plan.' });
    return;
  }

  try {
    const admin = createRestrictedAdminClient();
    const updatePayload: Record<string, unknown> = {
      plan_id: parsed.data.planId,
      updated_at: new Date().toISOString(),
    };
    if (parsed.data.status) {
      updatePayload.status = parsed.data.status;
      if (parsed.data.status === 'cancelled') {
        updatePayload.cancelled_at = new Date().toISOString();
      }
      await admin
        .from('hospitals')
        .update({ status: parsed.data.status, updated_at: new Date().toISOString() })
        .eq('id', hospitalId);
    }

    await admin.from('subscriptions').update(updatePayload).eq('hospital_id', hospitalId);

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId,
      action: 'super_admin.subscription_updated',
      resourceType: 'subscription',
      resourceId: hospitalId,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: updatePayload,
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to change subscription plan.') });
  }
});

// Protected, audited soft deletion requiring explicit hospital slug confirmation
router.post('/hospitals/:hospitalId/archive', requireCsrfProtection, async (req, res) => {
  const hospitalId = String(req.params.hospitalId);
  const parsed = z.object({ confirmSlug: z.string().trim().min(1) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Confirm the hospital slug to proceed.' });
    return;
  }

  try {
    const admin = createRestrictedAdminClient();
    const { data: hosp } = await admin
      .from('hospitals')
      .select('id, slug, name')
      .eq('id', hospitalId)
      .maybeSingle();

    if (!hosp || hosp.slug !== parsed.data.confirmSlug) {
      res.status(400).json({ error: 'Confirmation slug did not match.' });
      return;
    }

    // Soft-archive to preserve medical records & legal retention requirements
    await admin
      .from('hospitals')
      .update({
        status: 'cancelled',
        deleted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', hospitalId);

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId,
      action: 'super_admin.hospital_archived',
      resourceType: 'hospital',
      resourceId: hospitalId,
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { name: hosp.name, slug: hosp.slug },
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err, 'Failed to archive hospital.') });
  }
});

// Plans
router.get('/plans', async (_req, res) => {
  const admin = createRestrictedAdminClient();
  const { data, error } = await admin
    .from('subscription_plans')
    .select('*')
    .order('monthly_price_cents', { ascending: true });
  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ plans: data || [] });
});

router.patch('/plans/:planId', requireCsrfProtection, async (req, res) => {
  const planId = String(req.params.planId);
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(100).optional(),
      monthly_price_cents: z.number().int().min(0).optional(),
      max_doctors: z.number().int().min(1).optional(),
      max_staff: z.number().int().min(1).optional(),
      is_active: z.boolean().optional(),
    })
    .strict()
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid plan update values.' });
    return;
  }

  const admin = createRestrictedAdminClient();
  const { data, error } = await admin
    .from('subscription_plans')
    .update({ ...parsed.data, updated_at: new Date().toISOString() })
    .eq('id', planId)
    .select('*')
    .single();

  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }

  await writeAuditLog({
    actorId: req.auth!.userId,
    action: 'super_admin.plan_updated',
    resourceType: 'subscription_plan',
    resourceId: planId,
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: parsed.data,
  });

  res.json({ plan: data });
});

// Payments history (Paddle disabled; records manual entries honestly)
router.get('/payments', async (_req, res) => {
  const admin = createRestrictedAdminClient();
  const { data, error } = await admin
    .from('payments')
    .select('*, hospitals(name)')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ payments: data || [] });
});

// Platform Audit Logs & Security Monitor
router.get('/audit-logs', async (req, res) => {
  const admin = createRestrictedAdminClient();
  const outcome = String(req.query.outcome || '').trim();
  const action = String(req.query.action || '').trim();
  const limit = Math.min(200, Math.max(10, Number(req.query.limit || 100)));

  let query = admin
    .from('audit_logs')
    .select('*, hospitals(name)')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (outcome && outcome !== 'all') query = query.eq('outcome', outcome);
  if (action) query = query.ilike('action', `%${action}%`);

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ logs: data || [] });
});

// Platform settings
router.get('/settings', async (_req, res) => {
  const admin = createRestrictedAdminClient();
  const { data, error } = await admin.from('platform_settings').select('*').eq('id', 1).single();
  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ settings: data });
});

router.patch('/settings', requireCsrfProtection, async (req, res) => {
  const parsed = z
    .object({
      default_trial_days: z.number().int().min(1).max(90).optional(),
      late_fee_percent: z.number().min(0).max(25).optional(),
      grace_period_days: z.number().int().min(0).max(60).optional(),
      support_email: z.string().trim().email().nullable().optional(),
      maintenance_banner: z.string().trim().max(240).nullable().optional(),
    })
    .strict()
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid platform settings.' });
    return;
  }

  const admin = createRestrictedAdminClient();
  const { data, error } = await admin
    .from('platform_settings')
    .update({ ...parsed.data, updated_by: req.auth!.userId, updated_at: new Date().toISOString() })
    .eq('id', 1)
    .select('*')
    .single();

  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }

  await writeAuditLog({
    actorId: req.auth!.userId,
    action: 'super_admin.settings_updated',
    resourceType: 'platform_settings',
    resourceId: '1',
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: parsed.data,
  });

  res.json({ settings: data });
});

export default router;
