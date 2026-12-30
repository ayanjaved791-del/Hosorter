import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Building2, UserPlus, CheckCircle2, AlertCircle } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import type { SessionState, SystemStatus } from '../../types';
import { Button, Field, Input, SegmentedTabs, Surface } from '../ui/Primitives';

export function SetupRequiredScreen({
  status,
  onRetry,
}: {
  status: SystemStatus;
  onRetry: () => void;
}) {
  const missing = status.missingVars || [];
  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
      <div className="w-full max-w-2xl">
        <div className="mb-6">
          <p className="font-display text-xl font-bold tracking-tight text-slate-900">Hosorter</p>
          <p className="text-sm text-slate-500">Smarter Hospital Management</p>
        </div>

        <Surface className="p-6 space-y-5">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
            <div>
              <h1 className="text-lg font-semibold text-slate-900">
                {!status.supabaseConfigured
                  ? 'Connect your Supabase project to launch Hosorter'
                  : 'Apply database migrations to finish setup'}
              </h1>
              <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                {!status.supabaseConfigured
                  ? 'Hosorter stores all hospital, clinical, and audit records in your external Supabase PostgreSQL instance with Row Level Security enabled. No sample or fake data is displayed before connection.'
                  : status.message || 'Supabase credentials are connected, but the schema tables were not found yet.'}
              </p>
            </div>
          </div>

          {!status.supabaseConfigured && missing.length > 0 && (
            <div className="border-t border-slate-200 pt-4">
              <p className="text-xs font-medium text-slate-700 mb-2">
                Add these server-side environment secrets (never prefix with VITE_):
              </p>
              <div className="space-y-1.5 font-mono text-xs bg-slate-50 border border-slate-200 rounded-md p-3 text-slate-800">
                {missing.map((v) => (
                  <div key={v}>{v}=</div>
                ))}
              </div>
            </div>
          )}

          <div className="border-t border-slate-200 pt-4 space-y-2 text-xs text-slate-600">
            <p className="font-medium text-slate-800">Database & Storage Setup Order:</p>
            <ol className="list-decimal list-inside space-y-1 font-mono text-[11px] text-slate-700">
              <li>supabase/migrations/0001_initial_schema.sql</li>
              <li>supabase/migrations/0002_rls_policies.sql</li>
              <li>supabase/migrations/0003_storage_policies.sql</li>
              <li>supabase/migrations/0004_functions_and_audit.sql</li>
            </ol>
            <p className="pt-1 text-slate-500">
              Enable Email/Password sign-in and TOTP Multi-Factor Authentication in your Supabase Auth settings.
            </p>
          </div>

          <div className="flex justify-end pt-2">
            <Button onClick={onRetry}>Recheck connection</Button>
          </div>
        </Surface>
      </div>
    </div>
  );
}

export function SuperAdminBootstrapScreen({ onComplete }: { onComplete: () => void }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/auth/bootstrap-super-admin', {
        method: 'POST',
        body: { fullName, email, password },
      });
      onComplete();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
      <div className="w-full max-w-md space-y-5">
        <div>
          <p className="font-display text-xl font-bold tracking-tight text-slate-900">Hosorter</p>
          <p className="text-sm text-slate-500">First-run platform owner setup</p>
        </div>

        <Surface className="p-6">
          <div className="flex items-start gap-2.5 mb-5">
            <ShieldCheck className="h-5 w-5 text-[#0F52BA] mt-0.5 shrink-0" />
            <div>
              <h1 className="text-base font-semibold text-slate-900">Initialize Super Admin</h1>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                This one-time setup locks permanently once completed. You will enroll TOTP two-factor authentication right after claiming ownership.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Owner full name">
              <Input value={fullName} onChange={(e) => setFullName(e.target.value)} required placeholder="Full name" />
            </Field>
            <Field label="Owner email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="owner@domain.com" />
            </Field>
            <Field label="Strong password" hint="Minimum 10 characters with uppercase, lowercase, and a number.">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </Field>
            {error && <p className="text-xs text-red-700">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? 'Initializing...' : 'Create Super Admin Account'}
            </Button>
          </form>
        </Surface>
      </div>
    </div>
  );
}

export function MfaGateScreen({
  session,
  onVerified,
  onLogout,
}: {
  session: SessionState;
  onVerified: () => void;
  onLogout: () => void;
}) {
  const verifiedFactor = session.totpFactors.find((f) => f.status === 'verified');
  const [factorId, setFactorId] = useState(verifiedFactor?.id || '');
  const [qrCode, setQrCode] = useState('');
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function startEnroll() {
    setError('');
    setBusy(true);
    try {
      const data = await apiRequest<{ factorId: string; qrCode: string; secret: string }>('/api/auth/mfa/enroll', {
        method: 'POST',
        body: { friendlyName: 'Hosorter Super Admin' },
      });
      setFactorId(data.factorId);
      setQrCode(data.qrCode);
      setSecret(data.secret);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/auth/mfa/verify', {
        method: 'POST',
        body: { factorId, code },
      });
      onVerified();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
      <div className="w-full max-w-md space-y-4">
        <Surface className="p-6 space-y-4">
          <div className="flex items-start gap-2.5">
            <KeyRound className="h-5 w-5 text-[#0F52BA] mt-0.5 shrink-0" />
            <div>
              <h1 className="text-base font-semibold text-slate-900">
                {verifiedFactor ? 'Two-factor verification required' : 'Enroll Super Admin authenticator'}
              </h1>
              <p className="mt-1 text-xs text-slate-600">
                Platform-owner controls require an <span className="font-mono">aal2</span> TOTP session verified through Supabase Auth.
              </p>
            </div>
          </div>

          {!factorId && (
            <Button className="w-full" onClick={startEnroll} disabled={busy}>
              {busy ? 'Preparing authenticator...' : 'Generate Authenticator QR Code'}
            </Button>
          )}

          {qrCode && (
            <div className="space-y-3 border-t border-slate-200 pt-4 text-center">
              <p className="text-xs text-slate-600">
                Scan this QR code in Google Authenticator, Authy, or 1Password:
              </p>
              <div className="mx-auto inline-block rounded border border-slate-200 bg-white p-2">
                <img src={qrCode} alt="TOTP MFA QR code" className="h-44 w-44" />
              </div>
              <p className="font-mono text-[11px] text-slate-600 break-all select-all">
                Manual key: {secret}
              </p>
            </div>
          )}

          {factorId && (
            <form onSubmit={handleVerify} className="space-y-3 border-t border-slate-200 pt-4">
              <Field label="6-digit authenticator code">
                <Input
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="font-mono tracking-widest text-center text-base"
                  required
                />
              </Field>
              {error && <p className="text-xs text-red-700">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
                {busy ? 'Verifying...' : 'Verify & Unlock Console'}
              </Button>
            </form>
          )}

          {!factorId && error && <p className="text-xs text-red-700">{error}</p>}

          <div className="pt-2 border-t border-slate-100 flex justify-end">
            <Button variant="ghost" size="sm" onClick={onLogout}>Sign out</Button>
          </div>
        </Surface>
      </div>
    </div>
  );
}

export function AcceptInviteScreen({
  token,
  onDone,
}: {
  token: string;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState<any>(null);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState('');

  useEffect(() => {
    apiRequest(`/api/invitations/preview?token=${encodeURIComponent(token)}`)
      .then(setPreview)
      .catch((err) => setError((err as ApiError).message));
  }, [token]);

  async function handleAccept(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiRequest('/api/invitations/accept', {
        method: 'POST',
        body: { token, password },
      });
      setSuccess(res.message);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
      <div className="w-full max-w-md space-y-4">
        <p className="font-display text-xl font-bold tracking-tight text-slate-900">Hosorter</p>
        <Surface className="p-6 space-y-4">
          {success ? (
            <div className="space-y-4 text-center">
              <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
              <p className="text-sm font-medium text-slate-900">{success}</p>
              <Button className="w-full" onClick={onDone}>Go to Sign In</Button>
            </div>
          ) : error && !preview ? (
            <div className="space-y-4">
              <p className="text-sm text-red-700">{error}</p>
              <Button variant="outline" onClick={onDone}>Return to Sign In</Button>
            </div>
          ) : preview ? (
            <form onSubmit={handleAccept} className="space-y-4">
              <div>
                <h1 className="text-base font-semibold text-slate-900">Accept staff invitation</h1>
                <p className="mt-1 text-xs text-slate-600">
                  {preview.hospitalName} invited you as <span className="font-medium capitalize">{preview.roleCode}</span> ({preview.email}).
                </p>
              </div>
              <Field label="Create your password" hint="Minimum 10 characters with uppercase, lowercase, and a number.">
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </Field>
              {error && <p className="text-xs text-red-700">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? 'Activating account...' : 'Set Password & Join Hospital'}
              </Button>
            </form>
          ) : (
            <p className="text-xs text-slate-500">Validating invitation link...</p>
          )}
        </Surface>
      </div>
    </div>
  );
}

export function AuthPortal({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [mode, setMode] = useState<'login' | 'patient' | 'hospital' | 'forgot'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');

  // Hospital registration state
  const [hospitalName, setHospitalName] = useState('');
  const [hospitalEmail, setHospitalEmail] = useState('');
  const [contactNumber, setContactNumber] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      if (mode === 'login') {
        await apiRequest('/api/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        onAuthenticated();
      } else if (mode === 'patient') {
        const res = await apiRequest('/api/auth/register-patient', {
          method: 'POST',
          body: { fullName, email, phone: phone || undefined, password },
        });
        if (res.emailVerificationRequired) {
          setNotice(res.message);
        } else {
          onAuthenticated();
        }
      } else if (mode === 'hospital') {
        const res = await apiRequest('/api/auth/register-hospital', {
          method: 'POST',
          body: {
            hospitalName,
            hospitalEmail,
            contactNumber,
            address,
            city,
            country,
            adminFullName: fullName,
            adminEmail: email,
            password,
          },
        });
        if (res.emailVerificationRequired) {
          setNotice(res.message);
        } else {
          onAuthenticated();
        }
      } else if (mode === 'forgot') {
        const res = await apiRequest('/api/auth/forgot-password', {
          method: 'POST',
          body: { email },
        });
        setNotice(res.message);
      }
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] grid lg:grid-cols-2">
      {/* Left: Restrained clinical brand column */}
      <div className="hidden lg:flex flex-col justify-between bg-white border-r border-slate-200 p-12">
        <div>
          <p className="font-display text-2xl font-bold tracking-tight text-slate-900">Hosorter</p>
          <p className="mt-1 text-sm text-slate-500">Smarter Hospital Management</p>
        </div>

        <div className="max-w-md space-y-6">
          <h1 className="text-3xl font-semibold leading-tight text-slate-900">
            Isolated hospital operations built for patient privacy.
          </h1>
          <p className="text-sm leading-relaxed text-slate-600">
            Manage clinics, departments, appointments, consultations, prescriptions, and pharmacy inventory from one platform—backed by strict per-hospital database isolation, explicit patient consent, and immutable audit trails.
          </p>
          <div className="grid grid-cols-2 gap-4 pt-4 border-t border-slate-200 text-xs text-slate-600">
            <div>
              <p className="font-semibold text-slate-900">Database isolation</p>
              <p className="mt-0.5">Row Level Security enforced via user JWT on every request.</p>
            </div>
            <div>
              <p className="font-semibold text-slate-900">Manual Auth + MFA</p>
              <p className="mt-0.5">Email and password only, with TOTP MFA for platform owners.</p>
            </div>
            <div>
              <p className="font-semibold text-slate-900">Patient consent</p>
              <p className="mt-0.5">Cross-hospital sharing requires explicit revocable consent.</p>
            </div>
            <div>
              <p className="font-semibold text-slate-900">Private files</p>
              <p className="mt-0.5">Medical documents use short-lived signed URLs after authorization.</p>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-400">
          Hosorter Multi-Tenant Healthcare Platform
        </p>
      </div>

      {/* Right: Auth form column */}
      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md space-y-5">
          <div className="lg:hidden">
            <p className="font-display text-xl font-bold tracking-tight text-slate-900">Hosorter</p>
            <p className="text-xs text-slate-500">Smarter Hospital Management</p>
          </div>

          <SegmentedTabs
            value={mode === 'forgot' ? 'login' : mode}
            onChange={(next) => {
              setError('');
              setNotice('');
              setMode(next);
            }}
            options={[
              { value: 'login', label: 'Sign in' },
              { value: 'patient', label: 'Patient signup' },
              { value: 'hospital', label: 'Register hospital' },
            ]}
          />

          <Surface className="p-6">
            <div className="mb-5">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                {mode === 'login' && 'Sign in with email'}
                {mode === 'patient' && (
                  <>
                    <UserPlus className="h-4 w-4 text-[#0F52BA]" />
                    Create global patient account
                  </>
                )}
                {mode === 'hospital' && (
                  <>
                    <Building2 className="h-4 w-4 text-[#0F52BA]" />
                    Register a hospital (7-day free trial)
                  </>
                )}
                {mode === 'forgot' && 'Reset your password'}
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {mode === 'login' && 'Manual email and password authentication. No social logins.'}
                {mode === 'patient' && 'One Hosorter account connects securely to multiple hospitals.'}
                {mode === 'hospital' && 'Start with full isolation, staff invitations, and a 7-day trial.'}
                {mode === 'forgot' && 'We will email a secure reset link if your address is registered.'}
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {mode === 'hospital' && (
                <>
                  <Field label="Hospital name">
                    <Input value={hospitalName} onChange={(e) => setHospitalName(e.target.value)} required placeholder="City Medical Centre" />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Hospital email">
                      <Input type="email" value={hospitalEmail} onChange={(e) => setHospitalEmail(e.target.value)} required />
                    </Field>
                    <Field label="Contact number">
                      <Input value={contactNumber} onChange={(e) => setContactNumber(e.target.value)} required />
                    </Field>
                  </div>
                  <Field label="Street address">
                    <Input value={address} onChange={(e) => setAddress(e.target.value)} required />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="City">
                      <Input value={city} onChange={(e) => setCity(e.target.value)} required />
                    </Field>
                    <Field label="Country">
                      <Input value={country} onChange={(e) => setCountry(e.target.value)} required />
                    </Field>
                  </div>
                  <div className="border-t border-slate-200 pt-3">
                    <p className="text-xs font-medium text-slate-700 mb-2">Primary Administrator</p>
                  </div>
                </>
              )}

              {(mode === 'patient' || mode === 'hospital') && (
                <Field label={mode === 'hospital' ? 'Administrator full name' : 'Full name'}>
                  <Input value={fullName} onChange={(e) => setFullName(e.target.value)} required />
                </Field>
              )}

              <Field label={mode === 'hospital' ? 'Administrator email' : 'Email address'}>
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
              </Field>

              {mode === 'patient' && (
                <Field label="Phone number (optional)">
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
                </Field>
              )}

              {mode !== 'forgot' && (
                <Field
                  label="Password"
                  hint={mode !== 'login' ? 'Minimum 10 characters with uppercase, lowercase, and a number.' : undefined}
                >
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  />
                </Field>
              )}

              {error && <p className="text-xs text-red-700">{error}</p>}
              {notice && <p className="text-xs text-emerald-700">{notice}</p>}

              <Button type="submit" className="w-full" disabled={busy}>
                {busy
                  ? 'Processing...'
                  : mode === 'login'
                  ? 'Sign in'
                  : mode === 'patient'
                  ? 'Create account'
                  : mode === 'hospital'
                  ? 'Register hospital & start trial'
                  : 'Send reset link'}
              </Button>
            </form>

            {mode === 'login' && (
              <div className="mt-4 pt-3 border-t border-slate-100 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setNotice('');
                    setMode('forgot');
                  }}
                  className="text-xs text-[#0F52BA] hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
            )}
            {mode === 'forgot' && (
              <div className="mt-4 pt-3 border-t border-slate-100 flex justify-start">
                <button
                  type="button"
                  onClick={() => setMode('login')}
                  className="text-xs text-[#0F52BA] hover:underline cursor-pointer"
                >
                  Back to sign in
                </button>
              </div>
            )}
          </Surface>
        </div>
      </div>
    </div>
  );
}
