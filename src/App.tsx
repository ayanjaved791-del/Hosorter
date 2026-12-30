import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Building2,
  CreditCard,
  ShieldCheck,
  Settings,
  Users,
  Calendar,
  Pill,
  FileText,
  FolderKanban,
  ClipboardList,
  UserCheck,
  Share2,
} from 'lucide-react';
import { apiRequest } from './lib/api';
import type { Membership, SessionState, SystemStatus } from './types';
import {
  AcceptInviteScreen,
  AuthPortal,
  MfaGateScreen,
  SetupRequiredScreen,
  SuperAdminBootstrapScreen,
} from './components/auth/AuthScreens';
import { AppShell, type NavItem } from './components/layout/AppShell';
import { ToastBanner } from './components/ui/Primitives';
import { SuperAdminDashboard } from './components/dashboards/SuperAdminDashboard';
import { ReceptionistDashboard } from './components/dashboards/ReceptionistDashboard';
import { DoctorDashboard } from './components/dashboards/DoctorDashboard';
import { PharmacistDashboard } from './components/dashboards/PharmacistDashboard';
import { PatientDashboard } from './components/dashboards/PatientDashboard';

const SUPER_ADMIN_NAV: NavItem[] = [
  { id: 'overview', label: 'Platform Overview', icon: LayoutDashboard },
  { id: 'hospitals', label: 'Hospitals', icon: Building2 },
  { id: 'subscriptions', label: 'Plans & Billing', icon: CreditCard },
  { id: 'audit', label: 'Audit & Security', icon: ShieldCheck },
  { id: 'settings', label: 'Platform Settings', icon: Settings },
];

const RECEPTIONIST_NAV: NavItem[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'patients', label: 'Patients', icon: Users },
  { id: 'staff', label: 'Staff & Invites', icon: UserCheck },
  { id: 'departments', label: 'Departments', icon: FolderKanban },
  { id: 'appointments', label: 'Appointments', icon: Calendar },
  { id: 'pharmacy', label: 'Medicine Stock', icon: Pill },
  { id: 'audit', label: 'Activity Logs', icon: ShieldCheck },
  { id: 'settings', label: 'Hospital Settings', icon: Settings },
];

const DOCTOR_NAV: NavItem[] = [
  { id: 'appointments', label: 'Appointments', icon: Calendar },
  { id: 'patients', label: 'Authorized Patients', icon: Users },
  { id: 'prescriptions', label: 'Prescriptions', icon: ClipboardList },
  { id: 'consented', label: 'Shared Records', icon: Share2 },
  { id: 'profile', label: 'Profile & Schedule', icon: Settings },
];

const PHARMACIST_NAV: NavItem[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'catalogue', label: 'Medicine Catalogue', icon: Pill },
  { id: 'ledger', label: 'Stock History', icon: ClipboardList },
  { id: 'prescriptions', label: 'Prescriptions', icon: FileText },
];

const PATIENT_NAV: NavItem[] = [
  { id: 'hospitals', label: 'My Hospitals', icon: Building2 },
  { id: 'book', label: 'Book Appointment', icon: Calendar },
  { id: 'appointments', label: 'Appointment History', icon: ClipboardList },
  { id: 'records', label: 'Medical History', icon: FileText },
  { id: 'medicines', label: 'Medicine Catalogue', icon: Pill },
  { id: 'consents', label: 'Consent & Sharing', icon: ShieldCheck },
];

export default function App() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [session, setSession] = useState<SessionState | null>(null);
  const [initializing, setInitializing] = useState(true);

  const [workspaceMode, setWorkspaceMode] = useState<'super_admin' | 'hospital'>('hospital');
  const [activeMembership, setActiveMembership] = useState<Membership | null>(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const inviteToken = new URLSearchParams(window.location.search).get('token');
  const isAcceptInvitePath = window.location.pathname.includes('accept-invite') && Boolean(inviteToken);

  function showToast(type: 'success' | 'error', message: string) {
    setToast({ type, message });
    setTimeout(() => setToast((prev) => (prev?.message === message ? null : prev)), 4500);
  }

  async function loadSession() {
    try {
      const s = await apiRequest<SessionState>('/api/auth/me');
      setSession(s);
      if (s.isSuperAdmin) {
        setWorkspaceMode('super_admin');
        setActiveTab('overview');
      } else if (s.memberships.length > 0) {
        const first = s.memberships[0];
        setWorkspaceMode('hospital');
        setActiveMembership(first);
        setActiveTab(defaultTabForRole(first.role_code));
      } else {
        setWorkspaceMode('hospital');
        setActiveMembership(null);
        setActiveTab('hospitals');
      }
    } catch {
      setSession(null);
    }
  }

  function defaultTabForRole(role: string) {
    if (role === 'doctor') return 'appointments';
    if (role === 'patient') return 'hospitals';
    return 'overview';
  }

  async function bootstrapCheck() {
    setInitializing(true);
    try {
      const sys = await apiRequest<SystemStatus>('/api/system/status');
      setStatus(sys);
      if (sys.supabaseConfigured && sys.schemaReady !== false && !sys.bootstrapRequired) {
        await loadSession();
      }
    } catch {
      setStatus({
        supabaseConfigured: false,
        bootstrapRequired: false,
        paddleEnabled: false,
        missingVars: ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
      });
    } finally {
      setInitializing(false);
    }
  }

  useEffect(() => {
    bootstrapCheck();
  }, []);

  async function handleLogout(allDevices: boolean) {
    try {
      await apiRequest(`/api/auth/logout${allDevices ? '?all=true' : ''}`, { method: 'POST' });
    } catch {
      // ignore
    }
    setSession(null);
    setActiveMembership(null);
    showToast('success', allDevices ? 'All sessions revoked.' : 'Signed out.');
  }

  if (isAcceptInvitePath && inviteToken) {
    return (
      <AcceptInviteScreen
        token={inviteToken}
        onDone={() => {
          window.history.replaceState({}, '', '/');
          bootstrapCheck();
        }}
      />
    );
  }

  if (initializing) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="text-center space-y-1">
          <p className="font-display text-lg font-bold text-slate-900">Hosorter</p>
          <p className="text-xs text-slate-500">Checking environment...</p>
        </div>
      </div>
    );
  }

  if (!status || !status.supabaseConfigured || status.schemaReady === false) {
    return <SetupRequiredScreen status={status || { supabaseConfigured: false, bootstrapRequired: false, paddleEnabled: false }} onRetry={bootstrapCheck} />;
  }

  if (status.bootstrapRequired && !session) {
    return (
      <SuperAdminBootstrapScreen
        onComplete={async () => {
          const sys = await apiRequest<SystemStatus>('/api/system/status');
          setStatus(sys);
          await loadSession();
        }}
      />
    );
  }

  if (!session) {
    return (
      <>
        <AuthPortal onAuthenticated={loadSession} />
        <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
      </>
    );
  }

  // Enforce Super Admin TOTP MFA (aal2) gate BEFORE rendering any console content
  if (session.isSuperAdmin && session.mfaRequired && workspaceMode === 'super_admin') {
    return (
      <MfaGateScreen
        session={session}
        onVerified={loadSession}
        onLogout={() => handleLogout(false)}
      />
    );
  }

  const effectiveRole = activeMembership?.role_code || 'patient';
  const navItems =
    workspaceMode === 'super_admin'
      ? SUPER_ADMIN_NAV
      : effectiveRole === 'receptionist'
      ? RECEPTIONIST_NAV
      : effectiveRole === 'doctor'
      ? DOCTOR_NAV
      : effectiveRole === 'pharmacist'
      ? PHARMACIST_NAV
      : PATIENT_NAV;

  const activeNavLabel = navItems.find((n) => n.id === activeTab)?.label || 'Dashboard';

  return (
    <>
      <AppShell
        session={session}
        activeMembership={activeMembership}
        workspaceMode={workspaceMode}
        onSelectWorkspace={(mode, membership) => {
          setWorkspaceMode(mode);
          if (mode === 'super_admin') {
            setActiveTab('overview');
          } else if (membership) {
            setActiveMembership(membership);
            setActiveTab(defaultTabForRole(membership.role_code));
          }
        }}
        navItems={navItems}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        pageTitle={activeNavLabel}
        pageSubtitle={
          workspaceMode === 'super_admin'
            ? 'Platform Administration · TOTP MFA Verified'
            : activeMembership?.hospital_name || 'Global Patient Account'
        }
        onLogout={handleLogout}
        onRefreshSession={loadSession}
      >
        {workspaceMode === 'super_admin' ? (
          <SuperAdminDashboard activeTab={activeTab} onToast={showToast} />
        ) : effectiveRole === 'receptionist' && activeMembership ? (
          <ReceptionistDashboard hospitalId={activeMembership.hospital_id} activeTab={activeTab} onToast={showToast} />
        ) : effectiveRole === 'doctor' && activeMembership ? (
          <DoctorDashboard hospitalId={activeMembership.hospital_id} activeTab={activeTab} onToast={showToast} />
        ) : effectiveRole === 'pharmacist' && activeMembership ? (
          <PharmacistDashboard hospitalId={activeMembership.hospital_id} activeTab={activeTab} onToast={showToast} />
        ) : (
          <PatientDashboard
            hospitalId={activeMembership?.hospital_id || null}
            memberships={session.memberships}
            activeTab={activeTab}
            onToast={showToast}
            onRefreshSession={loadSession}
          />
        )}
      </AppShell>
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}
