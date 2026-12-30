import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  requireAuth,
  requireCsrfProtection,
  requireHospitalRole,
  requireSupabase,
  writeAuditLog,
} from '../middleware.ts';
import {
  computeMedicineStatus,
  extensionForMime,
  generateAvailableSlots,
  generateInviteToken,
  hashToken,
  sanitizeFilename,
  sanitizePublicError,
  stripUntrustedKeys,
  verifyFileMagicBytes,
} from '../security.ts';

const router = Router();

const uploadPublic = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const uploadPrivate = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

router.use(requireSupabase, requireAuth);

// -----------------------------------------------------------------------------
// Global Patient Endpoints (No single-hospital header required)
// -----------------------------------------------------------------------------

router.get('/patient/hospitals/directory', async (req, res) => {
  const { data, error } = await req.auth!.userClient
    .from('hospitals')
    .select('id, name, city, country, address, contact_number, email, logo_url, status')
    .is('deleted_at', null)
    .in('status', ['trial', 'active'])
    .order('name', { ascending: true });

  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ hospitals: data || [] });
});

router.post('/patient/hospitals/:hospitalId/connect', requireCsrfProtection, async (req, res) => {
  const hospitalId = String(req.params.hospitalId);
  const auth = req.auth!;
  const parsed = z
    .object({
      phone: z.string().trim().max(32).optional(),
      dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']).optional(),
      allergies: z.string().trim().max(300).optional(),
    })
    .strict()
    .safeParse(stripUntrustedKeys(req.body || {}));

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid patient profile details.' });
    return;
  }

  try {
    // Check if already connected
    const existing = auth.memberships.find(
      (m) => m.hospital_id === hospitalId && m.role_code === 'patient'
    );
    if (existing) {
      res.json({ ok: true, alreadyConnected: true });
      return;
    }

    const mrn = `MRN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const { data: patient, error: pErr } = await auth.userClient
      .from('patient_profiles')
      .insert({
        hospital_id: hospitalId,
        user_id: auth.userId,
        mrn,
        full_name: auth.fullName,
        email: auth.email,
        phone: parsed.data.phone || null,
        date_of_birth: parsed.data.dateOfBirth || null,
        blood_group: parsed.data.bloodGroup || null,
        allergies: parsed.data.allergies || '',
      })
      .select('id')
      .single();

    if (pErr) {
      res.status(400).json({ error: sanitizePublicError(pErr, 'Unable to connect to this hospital.') });
      return;
    }

    // Membership insertion via user-scoped client blocked by default; use restricted helper after verifying target hospital is active
    const { createRestrictedAdminClient } = await import('../supabase.ts');
    const admin = createRestrictedAdminClient();
    const { data: hosp } = await admin
      .from('hospitals')
      .select('id, status')
      .eq('id', hospitalId)
      .is('deleted_at', null)
      .maybeSingle();

    if (!hosp || !['trial', 'active'].includes(hosp.status)) {
      res.status(404).json({ error: 'Hospital is not currently accepting registrations.' });
      return;
    }

    await admin.from('hospital_memberships').upsert({
      hospital_id: hospitalId,
      user_id: auth.userId,
      role_code: 'patient',
      is_active: true,
    });

    await writeAuditLog({
      actorId: auth.userId,
      hospitalId,
      action: 'patient.connected_hospital',
      resourceType: 'patient_profile',
      resourceId: patient.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      userClient: auth.userClient,
    });

    res.status(201).json({ ok: true, patientId: patient.id, mrn });
  } catch (err) {
    res.status(500).json({ error: sanitizePublicError(err) });
  }
});

// Patient cross-hospital consent management (patient owns grant & revoke)
router.get('/patient/consents', async (req, res) => {
  const { data, error } = await req.auth!.userClient
    .from('patient_consents')
    .select(
      '*, source_hospital:hospitals!patient_consents_source_hospital_id_fkey(name), target_hospital:hospitals!patient_consents_target_hospital_id_fkey(name)'
    )
    .eq('patient_user_id', req.auth!.userId)
    .order('created_at', { ascending: false });

  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ consents: data || [] });
});

router.post('/patient/consents', requireCsrfProtection, async (req, res) => {
  const parsed = z
    .object({
      sourceHospitalId: z.string().uuid(),
      targetHospitalId: z.string().uuid(),
      scope: z.array(z.enum(['medical_records', 'prescriptions', 'documents'])).min(1),
      purpose: z.string().trim().min(3).max(240),
      durationDays: z.number().int().min(1).max(180),
    })
    .strict()
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid consent parameters.' });
    return;
  }

  if (parsed.data.sourceHospitalId === parsed.data.targetHospitalId) {
    res.status(400).json({ error: 'Source and target hospitals must be different.' });
    return;
  }

  const auth = req.auth!;
  const { data: srcPatient } = await auth.userClient
    .from('patient_profiles')
    .select('id')
    .eq('hospital_id', parsed.data.sourceHospitalId)
    .eq('user_id', auth.userId)
    .maybeSingle();

  if (!srcPatient) {
    res.status(403).json({ error: 'You do not have a patient record at the selected source hospital.' });
    return;
  }

  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + parsed.data.durationDays);

  const { data: consent, error } = await auth.userClient
    .from('patient_consents')
    .insert({
      patient_user_id: auth.userId,
      source_hospital_id: parsed.data.sourceHospitalId,
      source_patient_id: srcPatient.id,
      target_hospital_id: parsed.data.targetHospitalId,
      scope: parsed.data.scope,
      purpose: parsed.data.purpose,
      expires_at: expiresAt.toISOString(),
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }

  await writeAuditLog({
    actorId: auth.userId,
    hospitalId: parsed.data.sourceHospitalId,
    action: 'consent.granted',
    resourceType: 'patient_consent',
    resourceId: consent.id,
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: {
      targetHospitalId: parsed.data.targetHospitalId,
      scope: parsed.data.scope,
      expiresAt: expiresAt.toISOString(),
    },
    userClient: auth.userClient,
  });

  res.status(201).json({ consent });
});

router.post('/patient/consents/:consentId/revoke', requireCsrfProtection, async (req, res) => {
  const consentId = String(req.params.consentId);
  const auth = req.auth!;
  const { data, error } = await auth.userClient
    .from('patient_consents')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', consentId)
    .eq('patient_user_id', auth.userId)
    .select('id, source_hospital_id, target_hospital_id')
    .single();

  if (error || !data) {
    res.status(404).json({ error: 'Consent grant not found.' });
    return;
  }

  await writeAuditLog({
    actorId: auth.userId,
    hospitalId: data.source_hospital_id,
    action: 'consent.revoked',
    resourceType: 'patient_consent',
    resourceId: data.id,
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: { targetHospitalId: data.target_hospital_id },
    userClient: auth.userClient,
  });

  res.json({ ok: true });
});

// -----------------------------------------------------------------------------
// Receptionist / Hospital Admin Routes (JWT-scoped RLS)
// -----------------------------------------------------------------------------

router.get(
  '/hospital/overview',
  requireHospitalRole(['receptionist'], { allowSuspendedRead: true }),
  async (req, res) => {
    const auth = req.auth!;
    const hId = auth.activeHospitalId!;
    const db = auth.userClient;

    const [{ count: patients }, { count: doctors }, { count: pharmacists }, { data: appts }, { data: meds }, { data: sub }] =
      await Promise.all([
        db.from('patient_profiles').select('id', { count: 'exact', head: true }).eq('hospital_id', hId),
        db.from('doctor_profiles').select('id', { count: 'exact', head: true }).eq('hospital_id', hId).eq('is_active', true),
        db.from('pharmacist_profiles').select('id', { count: 'exact', head: true }).eq('hospital_id', hId).eq('is_active', true),
        db.from('appointments').select('status, appointment_date').eq('hospital_id', hId),
        db.from('medicines').select('stock_quantity, low_stock_threshold, expiry_date').eq('hospital_id', hId),
        db.from('subscriptions').select('status, trial_ends_at, subscription_plans(name)').eq('hospital_id', hId).maybeSingle(),
      ]);

    const apptList = appts || [];
    const medStatuses = (meds || []).map((m) =>
      computeMedicineStatus(m.stock_quantity, m.low_stock_threshold, m.expiry_date)
    );

    res.json({
      hospitalId: hId,
      hospitalStatus: auth.activeHospitalStatus,
      counts: {
        patients: patients ?? 0,
        doctors: doctors ?? 0,
        pharmacists: pharmacists ?? 0,
        pendingAppointments: apptList.filter((a) => a.status === 'pending').length,
        confirmedAppointments: apptList.filter((a) => a.status === 'confirmed').length,
        completedAppointments: apptList.filter((a) => a.status === 'completed').length,
        lowStockMedicines: medStatuses.filter((s) => s === 'low_stock' || s === 'out_of_stock').length,
        expiredMedicines: medStatuses.filter((s) => s === 'expired').length,
      },
      appointmentChart: [
        { status: 'Pending', count: apptList.filter((a) => a.status === 'pending').length },
        { status: 'Confirmed', count: apptList.filter((a) => a.status === 'confirmed').length },
        { status: 'Completed', count: apptList.filter((a) => a.status === 'completed').length },
        { status: 'Rejected', count: apptList.filter((a) => a.status === 'rejected').length },
        { status: 'Cancelled', count: apptList.filter((a) => a.status === 'cancelled').length },
      ],
      subscription: sub || null,
    });
  }
);

// Departments (readable by any hospital member, managed by receptionist)
router.get(
  '/hospital/departments',
  requireHospitalRole(['receptionist', 'doctor', 'pharmacist', 'patient'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('departments')
      .select('*')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('name', { ascending: true });
    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ departments: data || [] });
  }
);

router.post('/hospital/departments', requireCsrfProtection, requireHospitalRole(['receptionist']), async (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(120),
      description: z.string().trim().max(300).optional(),
    })
    .strict()
    .safeParse(stripUntrustedKeys(req.body || {}));

  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid department details.' });
    return;
  }

  const { data, error } = await req.auth!.userClient
    .from('departments')
    .insert({
      hospital_id: req.auth!.activeHospitalId!, // ALWAYS server-derived from verified membership
      name: parsed.data.name,
      description: parsed.data.description || '',
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }
  res.status(201).json({ department: data });
});

router.delete('/hospital/departments/:id', requireCsrfProtection, requireHospitalRole(['receptionist']), async (req, res) => {
  const { error } = await req.auth!.userClient
    .from('departments')
    .delete()
    .eq('hospital_id', req.auth!.activeHospitalId!)
    .eq('id', String(req.params.id));

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ ok: true });
});

// Staff Invitations (time-limited, random CSPRNG, single-use, SHA-256 stored)
router.get('/hospital/invitations', requireHospitalRole(['receptionist']), async (req, res) => {
  const { data, error } = await req.auth!.userClient
    .from('staff_invitations')
    .select('id, email, full_name, role_code, department_id, expires_at, used_at, revoked_at, created_at')
    .eq('hospital_id', req.auth!.activeHospitalId!)
    .order('created_at', { ascending: false });

  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ invitations: data || [] });
});

router.post('/hospital/invitations', requireCsrfProtection, requireHospitalRole(['receptionist']), async (req, res) => {
  // Strictly blocks assigning 'super_admin' via Zod enum
  const parsed = z
    .object({
      email: z.string().trim().email().max(180),
      fullName: z.string().trim().min(2).max(120),
      roleCode: z.enum(['receptionist', 'doctor', 'pharmacist']),
      departmentId: z.string().uuid().nullable().optional(),
      expiresHours: z.number().int().min(1).max(168).optional(),
    })
    .strict()
    .safeParse(stripUntrustedKeys(req.body || {}));

  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invitation input.' });
    return;
  }

  const rawToken = generateInviteToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + (parsed.data.expiresHours || 48) * 3600 * 1000).toISOString();

  const { data, error } = await req.auth!.userClient
    .from('staff_invitations')
    .insert({
      hospital_id: req.auth!.activeHospitalId!,
      email: parsed.data.email.toLowerCase(),
      full_name: parsed.data.fullName,
      role_code: parsed.data.roleCode,
      department_id: parsed.data.departmentId || null,
      token_hash: tokenHash,
      expires_at: expiresAt,
      invited_by: req.auth!.userId,
    })
    .select('id, email, full_name, role_code, expires_at')
    .single();

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }

  await writeAuditLog({
    actorId: req.auth!.userId,
    hospitalId: req.auth!.activeHospitalId!,
    action: 'staff_invitation.created',
    resourceType: 'staff_invitation',
    resourceId: data.id,
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: { role: parsed.data.roleCode, email: parsed.data.email.toLowerCase(), expiresAt },
    userClient: req.auth!.userClient,
  });

  // Return plaintext token ONCE in response so receptionist can share securely; DB stores only SHA-256 hash
  res.status(201).json({
    invitation: data,
    inviteToken: rawToken,
    invitePath: `/accept-invite?token=${encodeURIComponent(rawToken)}`,
  });
});

router.post('/hospital/invitations/:id/revoke', requireCsrfProtection, requireHospitalRole(['receptionist']), async (req, res) => {
  const { error } = await req.auth!.userClient
    .from('staff_invitations')
    .update({ revoked_at: new Date().toISOString() })
    .eq('hospital_id', req.auth!.activeHospitalId!)
    .eq('id', String(req.params.id));

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ ok: true });
});

// Staff memberships management (cannot assign super_admin!)
router.get('/hospital/staff', requireHospitalRole(['receptionist']), async (req, res) => {
  const { data, error } = await req.auth!.userClient
    .from('hospital_memberships')
    .select('id, user_id, role_code, is_active, created_at, profiles(full_name, email, phone)')
    .eq('hospital_id', req.auth!.activeHospitalId!)
    .neq('role_code', 'patient')
    .order('created_at', { ascending: false });

  if (error) {
    res.status(500).json({ error: sanitizePublicError(error) });
    return;
  }
  res.json({ staff: data || [] });
});

router.patch('/hospital/staff/:membershipId', requireCsrfProtection, requireHospitalRole(['receptionist']), async (req, res) => {
  const parsed = z
    .object({
      roleCode: z.enum(['receptionist', 'doctor', 'pharmacist']).optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .safeParse(stripUntrustedKeys(req.body || {}));

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid role or status update.' });
    return;
  }

  const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (parsed.data.roleCode !== undefined) updateData.role_code = parsed.data.roleCode;
  if (parsed.data.isActive !== undefined) updateData.is_active = parsed.data.isActive;

  const { error } = await req.auth!.userClient
    .from('hospital_memberships')
    .update(updateData)
    .eq('hospital_id', req.auth!.activeHospitalId!)
    .eq('id', String(req.params.membershipId));

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }

  await writeAuditLog({
    actorId: req.auth!.userId,
    hospitalId: req.auth!.activeHospitalId!,
    action: 'staff_membership.updated',
    resourceType: 'hospital_membership',
    resourceId: String(req.params.membershipId),
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: updateData,
    userClient: req.auth!.userClient,
  });

  res.json({ ok: true });
});

// Patients directory (Receptionist & assigned Doctors)
router.get(
  '/hospital/patients',
  requireHospitalRole(['receptionist', 'doctor'], { allowSuspendedRead: true }),
  async (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const { data, error } = await req.auth!.userClient
      .from('patient_profiles')
      .select('*')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }

    const filtered = (data || []).filter((p: any) =>
      !search ||
      p.full_name.toLowerCase().includes(search) ||
      p.mrn.toLowerCase().includes(search) ||
      (p.email || '').toLowerCase().includes(search)
    );

    res.json({ patients: filtered });
  }
);

router.post('/hospital/patients', requireCsrfProtection, requireHospitalRole(['receptionist']), async (req, res) => {
  const parsed = z
    .object({
      fullName: z.string().trim().min(2).max(120),
      email: z.string().trim().email().max(180).optional().or(z.literal('')),
      phone: z.string().trim().max(32).optional(),
      dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
      gender: z.enum(['female', 'male', 'other', 'prefer_not_to_say']).optional(),
      bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']).optional(),
      allergies: z.string().trim().max(300).optional(),
      emergencyContact: z.string().trim().max(180).optional(),
      address: z.string().trim().max(240).optional(),
    })
    .strict()
    .safeParse(stripUntrustedKeys(req.body || {}));

  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid patient details.' });
    return;
  }

  const mrn = `MRN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const { data, error } = await req.auth!.userClient
    .from('patient_profiles')
    .insert({
      hospital_id: req.auth!.activeHospitalId!,
      mrn,
      full_name: parsed.data.fullName,
      email: parsed.data.email || null,
      phone: parsed.data.phone || null,
      date_of_birth: parsed.data.dateOfBirth || null,
      gender: parsed.data.gender || null,
      blood_group: parsed.data.bloodGroup || null,
      allergies: parsed.data.allergies || '',
      emergency_contact: parsed.data.emergencyContact || '',
      address: parsed.data.address || '',
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }

  await writeAuditLog({
    actorId: req.auth!.userId,
    hospitalId: req.auth!.activeHospitalId!,
    action: 'patient.registered',
    resourceType: 'patient_profile',
    resourceId: data.id,
    requestId: req.requestId,
    ipAddress: req.ip,
    userClient: req.auth!.userClient,
  });

  res.status(201).json({ patient: data });
});

// Doctors Directory (readable by hospital members)
router.get(
  '/hospital/doctors',
  requireHospitalRole(['receptionist', 'doctor', 'pharmacist', 'patient'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('doctor_profiles')
      .select('*, departments(name), doctor_availability(id, day_of_week, start_time, end_time, slot_minutes, is_active)')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('full_name', { ascending: true });

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ doctors: data || [] });
  }
);

router.get(
  '/hospital/doctors/me',
  requireHospitalRole(['doctor']),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('doctor_profiles')
      .select('*, departments(name), doctor_availability(id, day_of_week, start_time, end_time, slot_minutes, is_active)')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .eq('user_id', req.auth!.userId)
      .maybeSingle();

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ doctor: data });
  }
);

router.patch(
  '/hospital/doctors/me',
  requireCsrfProtection,
  requireHospitalRole(['doctor']),
  async (req, res) => {
    const parsed = z
      .object({
        full_name: z.string().trim().min(2).max(120).optional(),
        qualifications: z.string().trim().max(240).optional(),
        specialization: z.string().trim().max(160).optional(),
        years_experience: z.number().int().min(0).max(80).optional(),
        biography: z.string().trim().max(1200).optional(),
        department_id: z.string().uuid().nullable().optional(),
        consultation_fee_cents: z.number().int().min(0).optional(),
      })
      .strict()
      .safeParse(stripUntrustedKeys(req.body || {}));

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid doctor profile update.' });
      return;
    }

    const { data, error } = await req.auth!.userClient
      .from('doctor_profiles')
      .update({ ...parsed.data, updated_at: new Date().toISOString() })
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .eq('user_id', req.auth!.userId)
      .select('*')
      .single();

    if (error) {
      res.status(400).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ doctor: data });
  }
);

router.post(
  '/hospital/doctors/me/availability',
  requireCsrfProtection,
  requireHospitalRole(['doctor']),
  async (req, res) => {
    const parsed = z
      .object({
        dayOfWeek: z.number().int().min(0).max(6),
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endTime: z.string().regex(/^\d{2}:\d{2}$/),
        slotMinutes: z.number().int().min(10).max(120),
      })
      .strict()
      .safeParse(stripUntrustedKeys(req.body || {}));

    if (!parsed.success || parsed.data.endTime <= parsed.data.startTime) {
      res.status(400).json({ error: 'Provide a valid availability time window.' });
      return;
    }

    const { data: doc } = await req.auth!.userClient
      .from('doctor_profiles')
      .select('id')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .eq('user_id', req.auth!.userId)
      .single();

    if (!doc) {
      res.status(404).json({ error: 'Doctor profile not found.' });
      return;
    }

    const { data, error } = await req.auth!.userClient
      .from('doctor_availability')
      .insert({
        hospital_id: req.auth!.activeHospitalId!,
        doctor_id: doc.id,
        day_of_week: parsed.data.dayOfWeek,
        start_time: parsed.data.startTime,
        end_time: parsed.data.endTime,
        slot_minutes: parsed.data.slotMinutes,
      })
      .select('*')
      .single();

    if (error) {
      res.status(400).json({ error: sanitizePublicError(error) });
      return;
    }
    res.status(201).json({ slot: data });
  }
);

// Real server-computed available slots for a doctor on a given date
router.get(
  '/hospital/doctors/:doctorId/slots',
  requireHospitalRole(['receptionist', 'doctor', 'patient']),
  async (req, res) => {
    const doctorId = String(req.params.doctorId);
    const dateStr = String(req.query.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      res.status(400).json({ error: 'Provide a valid date (YYYY-MM-DD).' });
      return;
    }

    const dow = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    const db = req.auth!.userClient;
    const hId = req.auth!.activeHospitalId!;

    const [{ data: windows }, { data: booked }] = await Promise.all([
      db
        .from('doctor_availability')
        .select('start_time, end_time, slot_minutes')
        .eq('hospital_id', hId)
        .eq('doctor_id', doctorId)
        .eq('day_of_week', dow)
        .eq('is_active', true),
      db
        .from('appointments')
        .select('start_time')
        .eq('hospital_id', hId)
        .eq('doctor_id', doctorId)
        .eq('appointment_date', dateStr)
        .in('status', ['pending', 'confirmed']),
    ]);

    const bookedSet = new Set((booked || []).map((b: any) => String(b.start_time).slice(0, 5)));
    const slots = generateAvailableSlots(windows || [], bookedSet);
    res.json({ date: dateStr, slots });
  }
);

// Appointments (Receptionist, Doctor, Patient)
router.get(
  '/hospital/appointments',
  requireHospitalRole(['receptionist', 'doctor', 'patient'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('appointments')
      .select('*, patient_profiles(full_name, mrn), doctor_profiles(full_name, specialization), departments(name)')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('appointment_date', { ascending: false })
      .order('start_time', { ascending: true });

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ appointments: data || [] });
  }
);

router.post(
  '/hospital/appointments',
  requireCsrfProtection,
  requireHospitalRole(['receptionist', 'patient']),
  async (req, res) => {
    const parsed = z
      .object({
        patientId: z.string().uuid().optional(),
        doctorId: z.string().uuid(),
        departmentId: z.string().uuid().nullable().optional(),
        appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endTime: z.string().regex(/^\d{2}:\d{2}$/),
        reason: z.string().trim().max(400).optional(),
      })
      .strict()
      .safeParse(stripUntrustedKeys(req.body || {}));

    if (!parsed.success || parsed.data.endTime <= parsed.data.startTime) {
      res.status(400).json({ error: 'Provide a valid appointment slot.' });
      return;
    }

    const auth = req.auth!;
    const hId = auth.activeHospitalId!;
    let resolvedPatientId = parsed.data.patientId;

    if (auth.activeRole === 'patient') {
      const { data: ownPatient } = await auth.userClient
        .from('patient_profiles')
        .select('id')
        .eq('hospital_id', hId)
        .eq('user_id', auth.userId)
        .single();
      if (!ownPatient) {
        res.status(403).json({ error: 'Patient profile not found for this hospital.' });
        return;
      }
      resolvedPatientId = ownPatient.id;
    }

    if (!resolvedPatientId) {
      res.status(400).json({ error: 'Select a patient for this appointment.' });
      return;
    }

    const { data, error } = await auth.userClient
      .from('appointments')
      .insert({
        hospital_id: hId,
        patient_id: resolvedPatientId,
        doctor_id: parsed.data.doctorId,
        department_id: parsed.data.departmentId || null,
        appointment_date: parsed.data.appointmentDate,
        start_time: parsed.data.startTime,
        end_time: parsed.data.endTime,
        reason: parsed.data.reason || '',
        status: 'pending',
        created_by: auth.userId,
      })
      .select('*')
      .single();

    if (error) {
      res.status(error.code === '23505' ? 409 : 400).json({
        error:
          error.code === '23505'
            ? 'This time slot is already booked. Choose another available slot.'
            : sanitizePublicError(error),
      });
      return;
    }

    await writeAuditLog({
      actorId: auth.userId,
      hospitalId: hId,
      action: 'appointment.created',
      resourceType: 'appointment',
      resourceId: data.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      userClient: auth.userClient,
    });

    res.status(201).json({ appointment: data });
  }
);

router.patch(
  '/hospital/appointments/:id/status',
  requireCsrfProtection,
  requireHospitalRole(['receptionist', 'doctor', 'patient']),
  async (req, res) => {
    const parsed = z
      .object({
        status: z.enum(['confirmed', 'rejected', 'completed', 'cancelled']),
        rejectionReason: z.string().trim().max(300).optional(),
      })
      .strict()
      .safeParse(stripUntrustedKeys(req.body || {}));

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid appointment status.' });
      return;
    }

    if (req.auth!.activeRole === 'patient' && parsed.data.status !== 'cancelled') {
      res.status(403).json({ error: 'Patients may only cancel their own appointments.' });
      return;
    }

    const { data, error } = await req.auth!.userClient
      .from('appointments')
      .update({
        status: parsed.data.status,
        rejection_reason: parsed.data.rejectionReason || null,
        updated_at: new Date().toISOString(),
      })
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .eq('id', String(req.params.id))
      .select('*')
      .single();

    if (error) {
      res.status(403).json({ error: sanitizePublicError(error) });
      return;
    }

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId: req.auth!.activeHospitalId!,
      action: `appointment.${parsed.data.status}`,
      resourceType: 'appointment',
      resourceId: data.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      userClient: req.auth!.userClient,
    });

    res.json({ appointment: data });
  }
);

// Medical Records & Consultations (Doctor writes; Patient reads own; Pharmacist strictly BLOCKED from writing)
router.get(
  '/hospital/medical-records',
  requireHospitalRole(['doctor', 'patient'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('medical_records')
      .select('*, patient_profiles(full_name, mrn), doctor_profiles(full_name)')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('recorded_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId: req.auth!.activeHospitalId!,
      action: 'medical_record.listed',
      resourceType: 'medical_record',
      requestId: req.requestId,
      ipAddress: req.ip,
      userClient: req.auth!.userClient,
    });

    res.json({ records: data || [] });
  }
);

router.post(
  '/hospital/consultations',
  requireCsrfProtection,
  requireHospitalRole(['doctor']),
  async (req, res) => {
    const parsed = z
      .object({
        appointmentId: z.string().uuid(),
        patientId: z.string().uuid(),
        chiefComplaint: z.string().trim().min(2).max(500),
        examinationNotes: z.string().trim().max(2000).optional(),
        treatmentPlan: z.string().trim().max(2000).optional(),
        diagnosisName: z.string().trim().min(2).max(200).optional(),
        icdCode: z.string().trim().max(20).optional(),
        severity: z.enum(['mild', 'moderate', 'severe', 'critical']).optional(),
      })
      .strict()
      .safeParse(stripUntrustedKeys(req.body || {}));

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid consultation notes.' });
      return;
    }

    const auth = req.auth!;
    const hId = auth.activeHospitalId!;
    const db = auth.userClient;

    const { data: doc } = await db
      .from('doctor_profiles')
      .select('id')
      .eq('hospital_id', hId)
      .eq('user_id', auth.userId)
      .single();

    if (!doc) {
      res.status(403).json({ error: 'Doctor profile not found.' });
      return;
    }

    const { data: consult, error: cErr } = await db
      .from('consultations')
      .insert({
        hospital_id: hId,
        appointment_id: parsed.data.appointmentId,
        patient_id: parsed.data.patientId,
        doctor_id: doc.id,
        chief_complaint: parsed.data.chiefComplaint,
        examination_notes: parsed.data.examinationNotes || '',
        treatment_plan: parsed.data.treatmentPlan || '',
      })
      .select('*')
      .single();

    if (cErr) {
      res.status(400).json({ error: sanitizePublicError(cErr) });
      return;
    }

    if (parsed.data.diagnosisName) {
      await db.from('diagnoses').insert({
        hospital_id: hId,
        consultation_id: consult.id,
        patient_id: parsed.data.patientId,
        doctor_id: doc.id,
        diagnosis_name: parsed.data.diagnosisName,
        icd_code: parsed.data.icdCode || null,
        severity: parsed.data.severity || 'moderate',
      });
    }

    await db.from('medical_records').insert({
      hospital_id: hId,
      patient_id: parsed.data.patientId,
      doctor_id: doc.id,
      appointment_id: parsed.data.appointmentId,
      record_type: 'consultation',
      title: parsed.data.diagnosisName || parsed.data.chiefComplaint.slice(0, 80),
      summary: parsed.data.treatmentPlan || parsed.data.examinationNotes || parsed.data.chiefComplaint,
    });

    await writeAuditLog({
      actorId: auth.userId,
      hospitalId: hId,
      action: 'medical_record.created',
      resourceType: 'consultation',
      resourceId: consult.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      userClient: db,
    });

    res.status(201).json({ consultation: consult });
  }
);

// Doctor reads cross-hospital records ONLY when active patient_consent exists (audits every read!)
router.get(
  '/doctor/consented-records',
  requireHospitalRole(['doctor']),
  async (req, res) => {
    const sourceHospitalId = String(req.query.sourceHospitalId || '');
    const db = req.auth!.userClient;

    const { data: consents } = await db
      .from('patient_consents')
      .select('id, source_hospital_id, source_patient_id, scope, purpose, expires_at')
      .eq('target_hospital_id', req.auth!.activeHospitalId!)
      .is('revoked_at', null)
      .gt('expires_at', new Date().toISOString());

    const activeList = (consents || []).filter(
      (c: any) => !sourceHospitalId || c.source_hospital_id === sourceHospitalId
    );

    if (activeList.length === 0) {
      res.json({ consents: [], records: [], prescriptions: [] });
      return;
    }

    const srcIds = [...new Set(activeList.map((c: any) => c.source_hospital_id))];
    const [{ data: records }, { data: prescriptions }] = await Promise.all([
      db
        .from('medical_records')
        .select('*, hospitals(name), doctor_profiles(full_name)')
        .in('hospital_id', srcIds)
        .order('recorded_at', { ascending: false }),
      db
        .from('prescriptions')
        .select('*, hospitals(name), prescription_items(*)')
        .in('hospital_id', srcIds)
        .order('issued_at', { ascending: false }),
    ]);

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId: req.auth!.activeHospitalId!,
      action: 'consent.cross_hospital_records_viewed',
      resourceType: 'patient_consent',
      requestId: req.requestId,
      ipAddress: req.ip,
      metadata: { sourceHospitalIds: srcIds },
      userClient: db,
    });

    res.json({
      consents: activeList,
      records: records || [],
      prescriptions: prescriptions || [],
    });
  }
);

// Prescriptions (Doctor writes; Patient reads own; Pharmacist reads only)
router.get(
  '/hospital/prescriptions',
  requireHospitalRole(['doctor', 'patient', 'pharmacist'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('prescriptions')
      .select('*, patient_profiles(full_name, mrn), doctor_profiles(full_name), prescription_items(*)')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('issued_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ prescriptions: data || [] });
  }
);

router.post(
  '/hospital/prescriptions',
  requireCsrfProtection,
  requireHospitalRole(['doctor']),
  async (req, res) => {
    const parsed = z
      .object({
        patientId: z.string().uuid(),
        consultationId: z.string().uuid().nullable().optional(),
        notes: z.string().trim().max(1000).optional(),
        items: z
          .array(
            z.object({
              medicineName: z.string().trim().min(2).max(160),
              dosage: z.string().trim().min(1).max(80),
              frequency: z.string().trim().min(1).max(80),
              duration: z.string().trim().min(1).max(80),
              instructions: z.string().trim().max(240).optional(),
            })
          )
          .min(1)
          .max(25),
      })
      .strict()
      .safeParse(stripUntrustedKeys(req.body || {}));

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid prescription data.' });
      return;
    }

    const auth = req.auth!;
    const hId = auth.activeHospitalId!;
    const db = auth.userClient;

    const { data: doc } = await db
      .from('doctor_profiles')
      .select('id')
      .eq('hospital_id', hId)
      .eq('user_id', auth.userId)
      .single();

    if (!doc) {
      res.status(403).json({ error: 'Doctor profile not found.' });
      return;
    }

    const { data: rx, error: rxErr } = await db
      .from('prescriptions')
      .insert({
        hospital_id: hId,
        patient_id: parsed.data.patientId,
        doctor_id: doc.id,
        consultation_id: parsed.data.consultationId || null,
        notes: parsed.data.notes || '',
      })
      .select('*')
      .single();

    if (rxErr) {
      res.status(400).json({ error: sanitizePublicError(rxErr) });
      return;
    }

    await db.from('prescription_items').insert(
      parsed.data.items.map((item) => ({
        hospital_id: hId,
        prescription_id: rx.id,
        medicine_name: item.medicineName,
        dosage: item.dosage,
        frequency: item.frequency,
        duration: item.duration,
        instructions: item.instructions || '',
      }))
    );

    await writeAuditLog({
      actorId: auth.userId,
      hospitalId: hId,
      action: 'prescription.created',
      resourceType: 'prescription',
      resourceId: rx.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      userClient: db,
    });

    res.status(201).json({ prescription: rx });
  }
);

// Pharmacy Catalogue & Inventory (NO cart, checkout, or online purchasing)
router.get(
  '/hospital/medicines',
  requireHospitalRole(['receptionist', 'doctor', 'pharmacist', 'patient'], { allowSuspendedRead: true }),
  async (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const { data, error } = await req.auth!.userClient
      .from('medicines')
      .select('*, medicine_categories(name)')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('name', { ascending: true });

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }

    const enriched = (data || [])
      .map((m: any) => ({
        ...m,
        computed_status: computeMedicineStatus(m.stock_quantity, m.low_stock_threshold, m.expiry_date),
      }))
      .filter(
        (m: any) =>
          !search ||
          m.name.toLowerCase().includes(search) ||
          (m.manufacturer || '').toLowerCase().includes(search)
      );

    res.json({ medicines: enriched });
  }
);

router.post('/hospital/medicines', requireCsrfProtection, requireHospitalRole(['pharmacist']), async (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(160),
      description: z.string().trim().max(500).optional(),
      manufacturer: z.string().trim().max(140).optional(),
      batchNumber: z.string().trim().max(64).optional(),
      categoryId: z.string().uuid().nullable().optional(),
      unitPriceCents: z.number().int().min(0),
      stockQuantity: z.number().int().min(0),
      lowStockThreshold: z.number().int().min(0).default(15),
      expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      imageUrl: z.string().url().optional().nullable(),
      imageStorageKey: z.string().max(240).optional().nullable(),
    })
    .strict()
    .safeParse(stripUntrustedKeys(req.body || {}));

  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid medicine entry.' });
    return;
  }

  const hId = req.auth!.activeHospitalId!;
  const db = req.auth!.userClient;

  const { data: med, error } = await db
    .from('medicines')
    .insert({
      hospital_id: hId,
      category_id: parsed.data.categoryId || null,
      name: parsed.data.name,
      description: parsed.data.description || '',
      manufacturer: parsed.data.manufacturer || '',
      batch_number: parsed.data.batchNumber || '',
      unit_price_cents: parsed.data.unitPriceCents,
      stock_quantity: parsed.data.stockQuantity,
      low_stock_threshold: parsed.data.lowStockThreshold,
      expiry_date: parsed.data.expiryDate,
      image_url: parsed.data.imageUrl || null,
      image_storage_key: parsed.data.imageStorageKey || null,
    })
    .select('*')
    .single();

  if (error) {
    res.status(400).json({ error: sanitizePublicError(error) });
    return;
  }

  if (parsed.data.stockQuantity > 0) {
    await db.from('inventory_transactions').insert({
      hospital_id: hId,
      medicine_id: med.id,
      actor_id: req.auth!.userId,
      transaction_type: 'initial',
      quantity_delta: parsed.data.stockQuantity,
      quantity_after: parsed.data.stockQuantity,
      notes: 'Initial catalogue stock entry',
    });
  }

  res.status(201).json({ medicine: med });
});

router.post(
  '/hospital/medicines/:id/adjust',
  requireCsrfProtection,
  requireHospitalRole(['pharmacist']),
  async (req, res) => {
    const parsed = z
      .object({
        quantityDelta: z.number().int().refine((n) => n !== 0, 'Adjustment cannot be zero.'),
        transactionType: z.enum(['restock', 'dispense', 'adjustment', 'expired_writeoff']),
        notes: z.string().trim().max(240).optional(),
      })
      .strict()
      .safeParse(stripUntrustedKeys(req.body || {}));

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid stock adjustment.' });
      return;
    }

    const { data, error } = await req.auth!.userClient.rpc('adjust_medicine_stock', {
      p_hospital_id: req.auth!.activeHospitalId!,
      p_medicine_id: String(req.params.id),
      p_quantity_delta: parsed.data.quantityDelta,
      p_transaction_type: parsed.data.transactionType,
      p_notes: parsed.data.notes || '',
    });

    if (error) {
      res.status(400).json({ error: error.message || 'Stock adjustment failed.' });
      return;
    }
    res.json({ medicine: data });
  }
);

router.get(
  '/hospital/inventory-transactions',
  requireHospitalRole(['pharmacist', 'receptionist'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('inventory_transactions')
      .select('*, medicines(name)')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ transactions: data || [] });
  }
);

// Hospital Settings & Activity Logs
router.get(
  '/hospital/settings',
  requireHospitalRole(['receptionist'], { allowSuspendedRead: true }),
  async (req, res) => {
    const hId = req.auth!.activeHospitalId!;
    const db = req.auth!.userClient;
    const [{ data: hospital }, { data: settings }] = await Promise.all([
      db.from('hospitals').select('*').eq('id', hId).single(),
      db.from('hospital_settings').select('*').eq('hospital_id', hId).maybeSingle(),
    ]);
    res.json({ hospital, settings });
  }
);

router.patch('/hospital/settings', requireCsrfProtection, requireHospitalRole(['receptionist']), async (req, res) => {
  const parsed = z
    .object({
      contact_number: z.string().trim().min(5).max(32).optional(),
      address: z.string().trim().min(4).max(240).optional(),
      city: z.string().trim().min(2).max(100).optional(),
      country: z.string().trim().min(2).max(100).optional(),
      timezone: z.string().trim().max(64).optional(),
      appointment_slot_minutes: z.number().int().min(10).max(120).optional(),
      default_low_stock_threshold: z.number().int().min(0).max(500).optional(),
    })
    .strict()
    .safeParse(stripUntrustedKeys(req.body || {}));

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid hospital settings.' });
    return;
  }

  const hId = req.auth!.activeHospitalId!;
  const db = req.auth!.userClient;

  const hFields: Record<string, unknown> = {};
  const sFields: Record<string, unknown> = {};
  for (const k of ['contact_number', 'address', 'city', 'country'] as const) {
    if (parsed.data[k] !== undefined) hFields[k] = parsed.data[k];
  }
  for (const k of ['timezone', 'appointment_slot_minutes', 'default_low_stock_threshold'] as const) {
    if (parsed.data[k] !== undefined) sFields[k] = parsed.data[k];
  }

  if (Object.keys(hFields).length > 0) {
    await db.from('hospitals').update({ ...hFields, updated_at: new Date().toISOString() }).eq('id', hId);
  }
  if (Object.keys(sFields).length > 0) {
    await db.from('hospital_settings').update({ ...sFields, updated_at: new Date().toISOString() }).eq('hospital_id', hId);
  }

  res.json({ ok: true });
});

router.get(
  '/hospital/audit-logs',
  requireHospitalRole(['receptionist'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('audit_logs')
      .select('*')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ logs: data || [] });
  }
);

// -----------------------------------------------------------------------------
// Two-Tier Storage: Public Assets vs Private Signed-URL Medical Documents
// -----------------------------------------------------------------------------

router.post(
  '/files/upload-public',
  requireCsrfProtection,
  requireHospitalRole(['receptionist', 'doctor', 'pharmacist']),
  uploadPublic.single('file'),
  async (req, res) => {
    const file = req.file;
    const category = String(req.body?.category || 'general').replace(/[^a-z-]/g, '');
    if (!file) {
      res.status(400).json({ error: 'Attach an image file.' });
      return;
    }

    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(file.mimetype) || !verifyFileMagicBytes(file.buffer, file.mimetype)) {
      res.status(400).json({ error: 'Only valid PNG, JPEG, or WebP images are permitted.' });
      return;
    }

    const ext = extensionForMime(file.mimetype);
    const key = `${req.auth!.activeHospitalId!}/${category || 'assets'}/${crypto.randomUUID()}.${ext}`;

    const { error } = await req.auth!.userClient.storage
      .from('hosorter-public')
      .upload(key, file.buffer, { contentType: file.mimetype, upsert: false });

    if (error) {
      res.status(400).json({ error: sanitizePublicError(error, 'Image upload failed.') });
      return;
    }

    const { data: pub } = req.auth!.userClient.storage.from('hosorter-public').getPublicUrl(key);
    res.status(201).json({ storageKey: key, publicUrl: pub.publicUrl });
  }
);

router.post(
  '/files/upload-private',
  requireCsrfProtection,
  requireHospitalRole(['receptionist', 'doctor']),
  uploadPrivate.single('file'),
  async (req, res) => {
    const file = req.file;
    const patientId = String(req.body?.patientId || '').trim();
    const documentType = String(req.body?.documentType || 'other');
    if (!file || !/^[0-9a-f-]{36}$/i.test(patientId)) {
      res.status(400).json({ error: 'Attach a valid document and patient ID.' });
      return;
    }

    const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(file.mimetype) || !verifyFileMagicBytes(file.buffer, file.mimetype)) {
      res.status(400).json({ error: 'Only valid PDF, PNG, JPEG, or WebP medical documents are permitted.' });
      return;
    }

    const validDocTypes = ['prescription', 'lab_report', 'imaging', 'referral', 'other'];
    const safeType = validDocTypes.includes(documentType) ? documentType : 'other';

    const ext = extensionForMime(file.mimetype);
    const hId = req.auth!.activeHospitalId!;
    const key = `${hId}/${patientId}/${crypto.randomUUID()}.${ext}`;

    const { error: upErr } = await req.auth!.userClient.storage
      .from('hosorter-private')
      .upload(key, file.buffer, { contentType: file.mimetype, upsert: false });

    if (upErr) {
      res.status(403).json({ error: sanitizePublicError(upErr, 'Private document upload failed.') });
      return;
    }

    const { data: meta, error: metaErr } = await req.auth!.userClient
      .from('medical_documents')
      .insert({
        hospital_id: hId,
        patient_id: patientId,
        uploaded_by: req.auth!.userId,
        bucket_name: 'hosorter-private',
        storage_key: key,
        original_filename: sanitizeFilename(file.originalname),
        mime_type: file.mimetype,
        size_bytes: file.size,
        document_type: safeType,
      })
      .select('*')
      .single();

    if (metaErr) {
      res.status(400).json({ error: sanitizePublicError(metaErr) });
      return;
    }

    await writeAuditLog({
      actorId: req.auth!.userId,
      hospitalId: hId,
      action: 'medical_document.uploaded',
      resourceType: 'medical_document',
      resourceId: meta.id,
      requestId: req.requestId,
      ipAddress: req.ip,
      userClient: req.auth!.userClient,
    });

    res.status(201).json({ document: meta });
  }
);

router.get(
  '/files/private',
  requireHospitalRole(['receptionist', 'doctor', 'patient'], { allowSuspendedRead: true }),
  async (req, res) => {
    const { data, error } = await req.auth!.userClient
      .from('medical_documents')
      .select('id, hospital_id, patient_id, original_filename, mime_type, size_bytes, document_type, created_at')
      .eq('hospital_id', req.auth!.activeHospitalId!)
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: sanitizePublicError(error) });
      return;
    }
    res.json({ documents: data || [] });
  }
);

// Short-lived signed URL (120 seconds) generated strictly after RLS verification + audit log
router.get('/files/private/:id/signed-url', async (req, res) => {
  const docId = String(req.params.id);
  const auth = req.auth!;
  const db = auth.userClient;

  // Query runs via user-scoped JWT client — RLS denies unauthorized users or other hospitals!
  const { data: doc, error } = await db
    .from('medical_documents')
    .select('id, hospital_id, storage_key, original_filename')
    .eq('id', docId)
    .maybeSingle();

  if (error || !doc) {
    await writeAuditLog({
      actorId: auth.userId,
      action: 'medical_document.access_denied',
      resourceType: 'medical_document',
      resourceId: docId,
      requestId: req.requestId,
      ipAddress: req.ip,
      outcome: 'denied',
      userClient: db,
    });
    res.status(403).json({ error: 'Forbidden: You are not authorized to access this medical document.' });
    return;
  }

  const { data: signed, error: signErr } = await db.storage
    .from('hosorter-private')
    .createSignedUrl(doc.storage_key, 120);

  if (signErr || !signed?.signedUrl) {
    res.status(500).json({ error: 'Unable to issue short-lived document link.' });
    return;
  }

  await writeAuditLog({
    actorId: auth.userId,
    hospitalId: doc.hospital_id,
    action: 'medical_document.signed_url_issued',
    resourceType: 'medical_document',
    resourceId: doc.id,
    requestId: req.requestId,
    ipAddress: req.ip,
    metadata: { ttlSeconds: 120 },
    userClient: db,
  });

  res.json({ signedUrl: signed.signedUrl, expiresInSeconds: 120, filename: doc.original_filename });
});

export default router;
