import React, { useState } from 'react';
import { LogOut, Menu, Shield, X, ChevronDown } from 'lucide-react';
import type { Membership, SessionState } from '../../types';
import { cn, formatLabel } from '../../lib/utils';
import { Avatar, Button, Modal, StatusText } from '../ui/Primitives';
import { apiRequest, ApiError } from '../../lib/api';

export interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function AppShell({
  session,
  activeMembership,
  workspaceMode,
  onSelectWorkspace,
  navItems,
  activeTab,
  onSelectTab,
  pageTitle,
  pageSubtitle,
  headerAction,
  onLogout,
  onRefreshSession,
  children,
}: {
  session: SessionState;
  activeMembership: Membership | null;
  workspaceMode: 'super_admin' | 'hospital';
  onSelectWorkspace: (mode: 'super_admin' | 'hospital', membership?: Membership) => void;
  navItems: NavItem[];
  activeTab: string;
  onSelectTab: (tab: string) => void;
  pageTitle: string;
  pageSubtitle?: string;
  headerAction?: React.ReactNode;
  onLogout: (allDevices: boolean) => void;
  onRefreshSession: () => void;
  children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [enrollData, setEnrollData] = useState<{ factorId: string; qrCode: string; secret: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [secMsg, setSecMsg] = useState('');

  async function handleEnrollMfa() {
    setSecMsg('');
    try {
      const data = await apiRequest('/api/auth/mfa/enroll', {
        method: 'POST',
        body: { friendlyName: 'Hosorter Authenticator' },
      });
      setEnrollData(data);
    } catch (err) {
      setSecMsg((err as ApiError).message);
    }
  }

  async function handleVerifyMfa(e: React.FormEvent) {
    e.preventDefault();
    if (!enrollData) return;
    setSecMsg('');
    try {
      await apiRequest('/api/auth/mfa/verify', {
        method: 'POST',
        body: { factorId: enrollData.factorId, code: totpCode },
      });
      setEnrollData(null);
      setTotpCode('');
      setSecMsg('Two-factor authentication verified.');
      onRefreshSession();
    } catch (err) {
      setSecMsg((err as ApiError).message);
    }
  }

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white border-r border-slate-200">
      <div className="flex h-14 items-center justify-between px-4 border-b border-slate-200">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
          Hosorter
        </span>
        <button
          type="button"
          className="lg:hidden rounded p-1 text-slate-500 hover:bg-slate-100"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Workspace / Hospital context switcher */}
      <div className="p-3 border-b border-slate-200 space-y-1.5">
        <p className="px-1 text-[11px] font-medium text-slate-500">Workspace context</p>
        <div className="relative">
          <select
            className="w-full appearance-none rounded-md border border-slate-200 bg-slate-50 pl-2.5 pr-7 py-1.5 text-xs font-medium text-slate-900 focus:border-[#0F52BA] focus:outline-none"
            value={
              workspaceMode === 'super_admin'
                ? 'super_admin'
                : activeMembership?.id || ''
            }
            onChange={(e) => {
              const val = e.target.value;
              if (val === 'super_admin') {
                onSelectWorkspace('super_admin');
              } else {
                const m = session.memberships.find((item) => item.id === val);
                if (m) onSelectWorkspace('hospital', m);
              }
            }}
          >
            {session.isSuperAdmin && (
              <option value="super_admin">Platform Console (Super Admin)</option>
            )}
            {session.memberships.map((m) => (
              <option key={m.id} value={m.id}>
                {m.hospital_name} — {formatLabel(m.role_code)}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 top-2 h-3.5 w-3.5 text-slate-400" />
        </div>
        {workspaceMode === 'hospital' && activeMembership && (
          <div className="flex items-center justify-between px-1 text-[11px] text-slate-500">
            <span>{formatLabel(activeMembership.role_code)}</span>
            <StatusText status={activeMembership.hospital_status} />
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectTab(item.id);
                setMobileOpen(false);
              }}
              className={cn(
                'w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors cursor-pointer',
                active
                  ? 'bg-[#EEF4FC] text-[#0F52BA]'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Account footer */}
      <div className="border-t border-slate-200 p-3 space-y-2">
        <div className="flex items-center gap-2.5 px-1">
          <Avatar name={session.user.fullName} size="sm" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-slate-900">{session.user.fullName}</p>
            <p className="truncate text-[11px] text-slate-500">{session.user.email}</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSecurityOpen(true)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <Shield className="h-3.5 w-3.5" />
            Security
          </button>
          <button
            type="button"
            onClick={() => onLogout(false)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-64 h-full">{sidebarContent}</div>
          <div className="flex-1 bg-slate-900/30" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* Main viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 lg:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              className="lg:hidden rounded p-1.5 text-slate-600 hover:bg-slate-100"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-slate-900">{pageTitle}</h1>
              {pageSubtitle && <p className="truncate text-[11px] text-slate-500">{pageSubtitle}</p>}
            </div>
          </div>
          {headerAction && <div className="shrink-0">{headerAction}</div>}
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1320px] w-full mx-auto">
          {workspaceMode === 'hospital' && activeMembership?.hospital_status === 'suspended' && (
            <div className="mb-5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900">
              This hospital is currently suspended by platform administration. Write operations are disabled, while authorized read-only medical records remain accessible.
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Security & Session Modal */}
      <Modal
        open={securityOpen}
        onClose={() => setSecurityOpen(false)}
        title="Account Security & Sessions"
        description="Manage TOTP multi-factor authentication and active session revocation."
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3 text-xs">
            <div>
              <p className="font-medium text-slate-900">Session Assurance Level</p>
              <p className="text-slate-500">Current session verified via Supabase Auth</p>
            </div>
            <span className="font-mono font-semibold text-slate-800">{session.aal.toUpperCase()}</span>
          </div>

          <div className="space-y-2 border-b border-slate-200 pb-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-900">TOTP Authenticator (MFA)</p>
              <span className="text-xs text-slate-600">
                {session.totpFactors.some((f) => f.status === 'verified') ? 'Enabled' : 'Not enabled'}
              </span>
            </div>
            {!enrollData && (
              <Button variant="outline" size="sm" onClick={handleEnrollMfa}>
                Enroll authenticator app
              </Button>
            )}
            {enrollData && (
              <form onSubmit={handleVerifyMfa} className="space-y-3 pt-2">
                <img src={enrollData.qrCode} alt="MFA QR code" className="h-36 w-36 border border-slate-200 rounded p-1" />
                <p className="font-mono text-[11px] text-slate-600 break-all">{enrollData.secret}</p>
                <div className="flex gap-2">
                  <input
                    className="h-8 flex-1 rounded border border-slate-300 px-2 font-mono text-sm"
                    placeholder="6-digit code"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  />
                  <Button type="submit" size="sm">Verify</Button>
                </div>
              </form>
            )}
            {secMsg && <p className="text-xs text-slate-700">{secMsg}</p>}
          </div>

          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-medium text-slate-900">Logout from all devices</p>
              <p className="text-[11px] text-slate-500">Immediately revokes every active refresh token.</p>
            </div>
            <Button variant="danger" size="sm" onClick={() => onLogout(true)}>
              Revoke all sessions
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
