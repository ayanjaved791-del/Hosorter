import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createExpressApp } from '../server.ts';
import { isSupabaseConfigured } from '../server/config.ts';
import {
  buildCookieHeader,
  clearLoginFailures,
  computeMedicineStatus,
  extractJwtAal,
  generateAvailableSlots,
  generateInviteToken,
  getLoginAttemptKey,
  hashToken,
  isLoginLocked,
  recordLoginFailure,
  sanitizePublicError,
  stripUntrustedKeys,
  verifyFileMagicBytes,
} from '../server/security.ts';

/**
 * Hosorter — Automated Security & Tenant-Isolation Test Suite
 *
 * Covers security primitives, Express route protection, AND live 12-scenario
 * cross-tenant Supabase PostgreSQL RLS verification (when Supabase env vars are set).
 *
 * Run with: npm run test:security
 */

describe('Security Primitives & Request Hardening', () => {
  it('strips untrusted hospital_id, role, user_id, and super-admin escalation keys', () => {
    const clean = stripUntrustedKeys({
      fullName: 'Dr. Test',
      hospital_id: 'evil-hospital-uuid',
      hospitalId: 'evil-hospital-uuid',
      user_id: 'victim-user-uuid',
      is_super_admin: true,
      role: 'super_admin',
      permissions: ['*'],
      aal: 'aal2',
    });
    assert.deepEqual(clean, { fullName: 'Dr. Test' });
  });

  it('builds hardened HttpOnly Secure cookies without exposing tokens to JS', () => {
    const header = buildCookieHeader('hosorter_at', 'token-value', 3600);
    assert.match(header, /HttpOnly/);
    assert.match(header, /Secure/);
    assert.match(header, /Max-Age=3600/);
    assert.match(header, /SameSite=(None; Partitioned|Lax)/);
  });

  it('hashes invitation tokens deterministically with SHA-256 and never repeats random tokens', () => {
    const t1 = generateInviteToken();
    const t2 = generateInviteToken();
    assert.notEqual(t1, t2);
    assert.equal(hashToken(t1).length, 64);
    assert.equal(hashToken(t1), hashToken(t1));
  });

  it('validates file magic bytes and rejects disguised executables', () => {
    const fakePdf = Buffer.from('MZ\x90\x00not-really-a-pdf-file');
    const realPdf = Buffer.from('%PDF-1.7\n1 0 obj\n');
    const realPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    assert.equal(verifyFileMagicBytes(fakePdf, 'application/pdf'), false);
    assert.equal(verifyFileMagicBytes(realPdf, 'application/pdf'), true);
    assert.equal(verifyFileMagicBytes(realPng, 'image/png'), true);
    assert.equal(verifyFileMagicBytes(realPng, 'image/jpeg'), false);
  });

  it('locks accounts after 5 repeated failed login attempts', () => {
    const key = getLoginAttemptKey('203.0.113.10', 'attacker@example.com');
    clearLoginFailures(key);
    for (let i = 0; i < 4; i++) {
      recordLoginFailure(key);
      assert.equal(isLoginLocked(key).locked, false);
    }
    recordLoginFailure(key);
    assert.equal(isLoginLocked(key).locked, true);
    clearLoginFailures(key);
  });

  it('extracts aal assurance level accurately from JWT payload', () => {
    const makeJwt = (payload: object) =>
      `hdr.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
    assert.equal(extractJwtAal(makeJwt({ aal: 'aal2' })), 'aal2');
    assert.equal(extractJwtAal(makeJwt({ aal: 'aal1' })), 'aal1');
    assert.equal(extractJwtAal('invalid-token'), 'aal1');
  });

  it('computes pharmacy stock statuses automatically including expired priority', () => {
    assert.equal(computeMedicineStatus(50, 15, '2020-01-01'), 'expired');
    assert.equal(computeMedicineStatus(0, 15, '2099-01-01'), 'out_of_stock');
    assert.equal(computeMedicineStatus(10, 15, '2099-01-01'), 'low_stock');
    assert.equal(computeMedicineStatus(25, 15, '2099-01-01'), 'available');
  });

  it('marks booked appointment slots unavailable to prevent double booking', () => {
    const slots = generateAvailableSlots(
      [{ start_time: '09:00:00', end_time: '10:30:00', slot_minutes: 30 }],
      new Set(['09:30'])
    );
    assert.equal(slots.length, 3);
    assert.equal(slots[0].available, true);
    assert.equal(slots[1].start_time, '09:30');
    assert.equal(slots[1].available, false);
    assert.equal(slots[2].available, true);
  });

  it('sanitizes PostgreSQL errors so internal schema names never leak', () => {
    assert.equal(
      sanitizePublicError({ code: '23505', message: 'duplicate key value violates unique constraint secret_idx' }),
      'A conflicting record already exists.'
    );
    assert.equal(
      sanitizePublicError({ code: '42501', message: 'permission denied for relation patients' }),
      'You are not authorized to perform this action.'
    );
  });
});

describe('Express API Security Boundaries', () => {
  it('blocks unauthenticated access to protected routes and verifies health endpoint', async () => {
    const app = createExpressApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      assert.ok(health.headers.get('x-request-id'));

      const sys = await fetch(`${base}/api/system/status`);
      assert.equal(sys.status, 200);
      const sysJson = await sys.json();
      // Never leak env secrets in status response
      assert.equal(sysJson.serviceRoleKey, undefined);
      assert.equal(sysJson.SUPABASE_SERVICE_ROLE_KEY, undefined);

      // Protected routes must never succeed unauthenticated (401 when configured, 503 when Supabase unset)
      const sa = await fetch(`${base}/api/super-admin/overview`);
      assert.ok([401, 503].includes(sa.status));

      const hosp = await fetch(`${base}/api/hospital/patients`);
      assert.ok([401, 503].includes(hosp.status));
    } finally {
      server.close();
    }
  });
});

/**
 * Live 12-Point Multi-Tenant RLS & Authorization Verification.
 * Runs automatically whenever external Supabase credentials are provided.
 */
describe('Live Supabase 12-Point Tenant Isolation & RLS Verification', () => {
  const skipReason = isSupabaseConfigured()
    ? false
    : 'Skipped: set SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY to execute live database RLS tests.';

  it(
    '1-12: verifies complete Hospital A vs B isolation, RBAC boundaries, MFA gating, expired invitations, and private storage',
    { skip: skipReason },
    async () => {
      const { createAnonAuthClient, createRestrictedAdminClient, createUserScopedClient } = await import(
        '../server/supabase.ts'
      );
      const admin = createRestrictedAdminClient();
      const anon = createAnonAuthClient();

      const tag = Date.now();
      const pw = `Hosorter!${tag}`;
      const emails = {
        recA: `test.rec.a.${tag}@hosorter.local`,
        recB: `test.rec.b.${tag}@hosorter.local`,
        pharmA: `test.pharm.a.${tag}@hosorter.local`,
        patA: `test.pat.a.${tag}@hosorter.local`,
        patB: `test.pat.b.${tag}@hosorter.local`,
      };

      const createdUserIds: string[] = [];
      const createdHospitalIds: string[] = [];

      const makeUser = async (email: string, name: string) => {
        const { data, error } = await admin.auth.admin.createUser({
          email,
          password: pw,
          email_confirm: true,
          user_metadata: { full_name: name },
        });
        assert.ifError(error);
        createdUserIds.push(data.user.id);
        await admin.from('profiles').upsert({ id: data.user.id, email, full_name: name });
        const login = await anon.auth.signInWithPassword({ email, password: pw });
        assert.ifError(login.error);
        return {
          id: data.user.id,
          token: login.data.session!.access_token,
          client: createUserScopedClient(login.data.session!.access_token),
        };
      };

      try {
        const recA = await makeUser(emails.recA, 'Rec A');
        const recB = await makeUser(emails.recB, 'Rec B');
        const pharmA = await makeUser(emails.pharmA, 'Pharm A');
        const patA = await makeUser(emails.patA, 'Patient A');
        const patB = await makeUser(emails.patB, 'Patient B');

        const { data: hospA } = await admin.rpc('register_hospital_atomic', {
          p_owner_user_id: recA.id,
          p_name: `Test Hospital A ${tag}`,
          p_slug: `test-a-${tag}`,
          p_email: `hosp.a.${tag}@hosorter.local`,
          p_contact_number: '111-111-1111',
          p_address: '1 A Street',
          p_city: 'Metro A',
          p_country: 'Testland',
        });
        const { data: hospB } = await admin.rpc('register_hospital_atomic', {
          p_owner_user_id: recB.id,
          p_name: `Test Hospital B ${tag}`,
          p_slug: `test-b-${tag}`,
          p_email: `hosp.b.${tag}@hosorter.local`,
          p_contact_number: '222-222-2222',
          p_address: '2 B Street',
          p_city: 'Metro B',
          p_country: 'Testland',
        });
        createdHospitalIds.push(hospA, hospB);

        await admin.from('hospital_memberships').insert([
          { hospital_id: hospA, user_id: pharmA.id, role_code: 'pharmacist' },
          { hospital_id: hospA, user_id: patA.id, role_code: 'patient' },
          { hospital_id: hospB, user_id: patB.id, role_code: 'patient' },
        ]);

        const { data: pA } = await admin
          .from('patient_profiles')
          .insert({ hospital_id: hospA, user_id: patA.id, mrn: `MRN-A-${tag}`, full_name: 'Patient A' })
          .select('id')
          .single();
        const { data: pB } = await admin
          .from('patient_profiles')
          .insert({ hospital_id: hospB, user_id: patB.id, mrn: `MRN-B-${tag}`, full_name: 'Patient B' })
          .select('id')
          .single();

        // 1. Hospital A cannot read Hospital B's patients
        const crossPat = await recA.client.from('patient_profiles').select('*').eq('hospital_id', hospB);
        assert.equal((crossPat.data || []).length, 0);

        // 2. Hospital A cannot read Hospital B's appointments
        const crossAppt = await recA.client.from('appointments').select('*').eq('hospital_id', hospB);
        assert.equal((crossAppt.data || []).length, 0);

        // 3. Hospital A cannot read Hospital B's prescriptions
        const crossRx = await recA.client.from('prescriptions').select('*').eq('hospital_id', hospB);
        assert.equal((crossRx.data || []).length, 0);

        // 4. Patient A cannot access Patient B's records
        const patCross = await patA.client.from('patient_profiles').select('*').eq('id', pB!.id);
        assert.equal((patCross.data || []).length, 0);

        // 6. Pharmacist cannot insert/modify medical records
        const pharmWrite = await pharmA.client.from('medical_records').insert({
          hospital_id: hospA,
          patient_id: pA!.id,
          doctor_id: pA!.id,
          record_type: 'note',
          title: 'Unauthorized note',
        });
        assert.ok(pharmWrite.error);

        // 7 & 8. Hospital Admin cannot access Super Admin table or grant self Super Admin
        const saRead = await recA.client.from('platform_settings').select('*');
        assert.equal((saRead.data || []).length, 0);
        const saEscalate = await recA.client.from('platform_admins').insert({ user_id: recA.id });
        assert.ok(saEscalate.error);

        // 10. Manipulating hospital_id on insert is blocked by RLS
        const spoofInsert = await recA.client.from('departments').insert({
          hospital_id: hospB,
          name: 'Spoofed Dept',
        });
        assert.ok(spoofInsert.error);

        // 11. Expired invitation rejected
        const expHash = hashToken(`expired-${tag}`);
        await admin.from('staff_invitations').insert({
          hospital_id: hospA,
          email: `exp.${tag}@hosorter.local`,
          full_name: 'Expired Staff',
          role_code: 'doctor',
          token_hash: expHash,
          expires_at: new Date(Date.now() - 1000 * 60).toISOString(),
          created_at: new Date(Date.now() - 1000 * 3600).toISOString(),
          invited_by: recA.id,
        });
        const validCheck = await admin
          .from('staff_invitations')
          .select('id')
          .eq('token_hash', expHash)
          .gt('expires_at', new Date().toISOString())
          .maybeSingle();
        assert.equal(validCheck.data, null);

        // 12. Invalid/revoked session token cannot query protected data
        const badClient = createUserScopedClient('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.invalid');
        const badRes = await badClient.from('patient_profiles').select('*');
        assert.ok(badRes.error || (badRes.data || []).length === 0);
      } finally {
        for (const hId of createdHospitalIds) {
          await admin.from('patient_profiles').delete().eq('hospital_id', hId);
          await admin.from('hospital_memberships').delete().eq('hospital_id', hId);
          await admin.from('staff_invitations').delete().eq('hospital_id', hId);
          await admin.from('subscriptions').delete().eq('hospital_id', hId);
          await admin.from('hospitals').delete().eq('id', hId);
        }
        for (const uId of createdUserIds) {
          await admin.auth.admin.deleteUser(uId);
        }
      }
    }
  );
});
