import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { Plus, Search } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { formatCurrency, formatDate, formatDateTime, formatLabel } from '../../lib/utils';
import {
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  StatCell,
  StatusText,
  Surface,
  TableSkeleton,
} from '../ui/Primitives';

export function SuperAdminDashboard({
  activeTab,
  onToast,
}: {
  activeTab: string;
  onToast: (type: 'success' | 'error', message: string) => void;
}) {
  const [overview, setOverview] = useState<any>(null);
  const [hospitals, setHospitals] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [logOutcome, setLogOutcome] = useState('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [suspendTarget, setSuspendTarget] = useState<any>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [trialTarget, setTrialTarget] = useState<any>(null);
  const [trialDays, setTrialDays] = useState(7);
  const [archiveTarget, setArchiveTarget] = useState<any>(null);
  const [confirmSlug, setConfirmSlug] = useState('');

  const [newHospital, setNewHospital] = useState({
    name: '',
    email: '',
    contactNumber: '',
    address: '',
    city: '',
    country: '',
    adminFullName: '',
    adminEmail: '',
    temporaryPassword: '',
  });

  async function loadTabData() {
    setLoading(true);
    try {
      if (activeTab === 'overview') {
        const data = await apiRequest('/api/super-admin/overview');
        setOverview(data);
      } else if (activeTab === 'hospitals') {
        const [hRes, pRes] = await Promise.all([
          apiRequest(`/api/super-admin/hospitals?search=${encodeURIComponent(search)}&status=${encodeURIComponent(statusFilter)}`),
          apiRequest('/api/super-admin/plans'),
        ]);
        setHospitals(hRes.hospitals || []);
        setPlans(pRes.plans || []);
      } else if (activeTab === 'subscriptions') {
        const [pRes, payRes] = await Promise.all([
          apiRequest('/api/super-admin/plans'),
          apiRequest('/api/super-admin/payments'),
        ]);
        setPlans(pRes.plans || []);
        setPayments(payRes.payments || []);
      } else if (activeTab === 'audit') {
        const res = await apiRequest(`/api/super-admin/audit-logs?outcome=${encodeURIComponent(logOutcome)}`);
        setLogs(res.logs || []);
      } else if (activeTab === 'settings') {
        const res = await apiRequest('/api/super-admin/settings');
        setSettings(res.settings);
      }
    } catch (err) {
      onToast('error', (err as ApiError).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTabData();
  }, [activeTab, statusFilter, logOutcome]);

  async function handleCreateHospital(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/super-admin/hospitals', {
        method: 'POST',
        body: newHospital,
      });
      setCreateOpen(false);
      setNewHospital({
        name: '',
        email: '',
        contactNumber: '',
        address: '',
        city: '',
        country: '',
        adminFullName: '',
        adminEmail: '',
        temporaryPassword: '',
      });
      onToast('success', 'Hospital registered with a 7-day free trial.');
      loadTabData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleSuspend(e: React.FormEvent) {
    e.preventDefault();
    if (!suspendTarget) return;
    try {
      await apiRequest(`/api/super-admin/hospitals/${suspendTarget.id}/suspend`, {
        method: 'POST',
        body: { reason: suspendReason },
      });
      setSuspendTarget(null);
      setSuspendReason('');
      onToast('success', 'Hospital suspended immediately.');
      loadTabData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleReactivate(h: any) {
    try {
      await apiRequest(`/api/super-admin/hospitals/${h.id}/reactivate`, { method: 'POST' });
      onToast('success', `${h.name} reactivated.`);
      loadTabData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleExtendTrial(e: React.FormEvent) {
    e.preventDefault();
    if (!trialTarget) return;
    try {
      await apiRequest(`/api/super-admin/hospitals/${trialTarget.id}/extend-trial`, {
        method: 'POST',
        body: { days: Number(trialDays) },
      });
      setTrialTarget(null);
      onToast('success', `Trial extended by ${trialDays} days.`);
      loadTabData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleChangePlan(hospitalId: string, planId: string) {
    try {
      await apiRequest(`/api/super-admin/hospitals/${hospitalId}/change-plan`, {
        method: 'POST',
        body: { planId },
      });
      onToast('success', 'Subscription plan updated.');
      loadTabData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleArchive(e: React.FormEvent) {
    e.preventDefault();
    if (!archiveTarget) return;
    try {
      await apiRequest(`/api/super-admin/hospitals/${archiveTarget.id}/archive`, {
        method: 'POST',
        body: { confirmSlug },
      });
      setArchiveTarget(null);
      setConfirmSlug('');
      onToast('success', 'Hospital archived (clinical records preserved).');
      loadTabData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    try {
      const res = await apiRequest('/api/super-admin/settings', {
        method: 'PATCH',
        body: {
          default_trial_days: Number(settings.default_trial_days),
          late_fee_percent: Number(settings.late_fee_percent),
          grace_period_days: Number(settings.grace_period_days),
          support_email: settings.support_email || null,
          maintenance_banner: settings.maintenance_banner || null,
        },
      });
      setSettings(res.settings);
      onToast('success', 'Platform settings saved.');
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleSavePlanPrice(plan: any, newCents: number) {
    try {
      await apiRequest(`/api/super-admin/plans/${plan.id}`, {
        method: 'PATCH',
        body: { monthly_price_cents: newCents },
      });
      onToast('success', `${plan.name} pricing updated.`);
      loadTabData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  if (activeTab === 'overview') {
    return (
      <div className="space-y-6">
        <Surface>
          <div className="grid grid-cols-2 lg:grid-cols-4 border-b border-slate-200">
            <StatCell label="Total hospitals" value={overview?.totalHospitals ?? '—'} />
            <StatCell label="Active hospitals" value={overview?.activeHospitals ?? '—'} />
            <StatCell label="Free trials" value={overview?.trialHospitals ?? '—'} note={`${overview?.expiredTrials ?? 0} expired`} />
            <StatCell label="Suspended" value={overview?.suspendedHospitals ?? '—'} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4">
            <StatCell label="Active subscriptions" value={overview?.activeSubscriptions ?? '—'} />
            <StatCell label="Monthly recurring revenue" value={overview ? formatCurrency(overview.mrrCents) : '—'} />
            <StatCell label="Recorded payments" value={overview ? formatCurrency(overview.recordedPaymentsCents) : '—'} note="Paddle billing disabled" />
            <StatCell label="Immutable audit events" value={overview?.auditLogCount ?? '—'} />
          </div>
        </Surface>

        <Surface className="p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-slate-900">Hospitals by status</h2>
            <p className="text-xs text-slate-500">Live distribution across tenant accounts.</p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={overview?.statusDistribution || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="status" tick={{ fontSize: 12, fill: '#475569' }} axisLine={{ stroke: '#CBD5E1' }} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ fontSize: 12, borderColor: '#CBD5E1', borderRadius: 6 }} />
                <Bar dataKey="count" fill="#0F52BA" radius={[4, 4, 0, 0]} maxBarSize={48} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Surface>
      </div>
    );
  }

  if (activeTab === 'hospitals') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadTabData()}
                placeholder="Search hospital name, city, email"
                className="pl-8 w-64 h-8 text-xs"
              />
            </div>
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-40 h-8 text-xs">
              <option value="all">All statuses</option>
              <option value="trial">Trial</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="past_due">Past Due</option>
              <option value="cancelled">Cancelled</option>
            </Select>
            <Button variant="outline" size="sm" onClick={loadTabData}>Filter</Button>
          </div>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            Register hospital
          </Button>
        </div>

        <Surface className="overflow-x-auto">
          {loading ? (
            <TableSkeleton rows={4} cols={6} />
          ) : hospitals.length === 0 ? (
            <EmptyState
              title="No hospitals registered yet"
              description="Registered hospitals and clinics will appear here with their trial status, subscription plan, and isolation controls."
              action={<Button size="sm" onClick={() => setCreateOpen(true)}>Register first hospital</Button>}
            />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 font-medium">
                <tr>
                  <th className="px-4 py-2.5">Hospital</th>
                  <th className="px-4 py-2.5">Location</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Plan</th>
                  <th className="px-4 py-2.5">Trial ends</th>
                  <th className="px-4 py-2.5 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hospitals.map((h) => {
                  const sub = Array.isArray(h.subscriptions) ? h.subscriptions[0] : h.subscriptions;
                  return (
                    <tr key={h.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{h.name}</p>
                        <p className="text-[11px] text-slate-500">{h.email} · <span className="font-mono">{h.slug}</span></p>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{h.city}, {h.country}</td>
                      <td className="px-4 py-3"><StatusText status={h.status} /></td>
                      <td className="px-4 py-3">
                        <select
                          className="rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                          value={sub?.plan_id || ''}
                          onChange={(e) => handleChangePlan(h.id, e.target.value)}
                        >
                          {plans.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-600">{formatDate(sub?.trial_ends_at)}</td>
                      <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                        <Button variant="outline" size="sm" onClick={() => setTrialTarget(h)}>Extend trial</Button>
                        {h.status === 'suspended' ? (
                          <Button variant="outline" size="sm" onClick={() => handleReactivate(h)}>Reactivate</Button>
                        ) : (
                          <Button variant="outline" size="sm" onClick={() => setSuspendTarget(h)}>Suspend</Button>
                        )}
                        <Button variant="ghost" size="sm" className="text-red-700" onClick={() => setArchiveTarget(h)}>Archive</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Surface>

        <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Register hospital" maxWidth="max-w-xl">
          <form onSubmit={handleCreateHospital} className="space-y-3">
            <Field label="Hospital name"><Input required value={newHospital.name} onChange={(e) => setNewHospital({ ...newHospital, name: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Hospital email"><Input required type="email" value={newHospital.email} onChange={(e) => setNewHospital({ ...newHospital, email: e.target.value })} /></Field>
              <Field label="Contact number"><Input required value={newHospital.contactNumber} onChange={(e) => setNewHospital({ ...newHospital, contactNumber: e.target.value })} /></Field>
            </div>
            <Field label="Address"><Input required value={newHospital.address} onChange={(e) => setNewHospital({ ...newHospital, address: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="City"><Input required value={newHospital.city} onChange={(e) => setNewHospital({ ...newHospital, city: e.target.value })} /></Field>
              <Field label="Country"><Input required value={newHospital.country} onChange={(e) => setNewHospital({ ...newHospital, country: e.target.value })} /></Field>
            </div>
            <div className="border-t border-slate-200 pt-3 grid grid-cols-2 gap-3">
              <Field label="Admin full name"><Input required value={newHospital.adminFullName} onChange={(e) => setNewHospital({ ...newHospital, adminFullName: e.target.value })} /></Field>
              <Field label="Admin email"><Input required type="email" value={newHospital.adminEmail} onChange={(e) => setNewHospital({ ...newHospital, adminEmail: e.target.value })} /></Field>
            </div>
            <Field label="Initial password" hint="Minimum 10 characters. Admin should rotate on first sign-in.">
              <Input required type="password" value={newHospital.temporaryPassword} onChange={(e) => setNewHospital({ ...newHospital, temporaryPassword: e.target.value })} />
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button type="submit">Create hospital</Button>
            </div>
          </form>
        </Modal>

        <Modal open={Boolean(suspendTarget)} onClose={() => setSuspendTarget(null)} title={`Suspend ${suspendTarget?.name || ''}`}>
          <form onSubmit={handleSuspend} className="space-y-4">
            <p className="text-xs text-slate-600">
              Suspension immediately blocks normal write operations across all staff while keeping authorized medical record reads available.
            </p>
            <Field label="Suspension reason">
              <Input required value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} placeholder="e.g. Overdue invoice past grace period" />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSuspendTarget(null)}>Cancel</Button>
              <Button type="submit" variant="danger">Suspend hospital</Button>
            </div>
          </form>
        </Modal>

        <Modal open={Boolean(trialTarget)} onClose={() => setTrialTarget(null)} title={`Extend trial — ${trialTarget?.name || ''}`}>
          <form onSubmit={handleExtendTrial} className="space-y-4">
            <Field label="Days to add">
              <Input type="number" min={1} max={90} value={trialDays} onChange={(e) => setTrialDays(Number(e.target.value))} required />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setTrialTarget(null)}>Cancel</Button>
              <Button type="submit">Extend trial</Button>
            </div>
          </form>
        </Modal>

        <Modal open={Boolean(archiveTarget)} onClose={() => setArchiveTarget(null)} title={`Archive ${archiveTarget?.name || ''}`}>
          <form onSubmit={handleArchive} className="space-y-4">
            <p className="text-xs text-slate-600">
              This archives the hospital tenant and blocks new logins. Medical records are preserved to satisfy retention obligations. Type <span className="font-mono font-semibold">{archiveTarget?.slug}</span> to confirm.
            </p>
            <Field label="Confirm hospital slug">
              <Input required value={confirmSlug} onChange={(e) => setConfirmSlug(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setArchiveTarget(null)}>Cancel</Button>
              <Button type="submit" variant="danger">Confirm archive</Button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  if (activeTab === 'subscriptions') {
    return (
      <div className="space-y-6">
        <div className="rounded-md border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
          Paddle automated billing is intentionally disabled in this release. Subscription plans, trial windows, grace periods, and manual payment history remain fully configurable.
        </div>

        <Surface className="overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Subscription plans</h2>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Plan</th>
                <th className="px-4 py-2.5">Limits</th>
                <th className="px-4 py-2.5">Monthly price</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {plans.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">{p.name}</p>
                    <p className="text-[11px] text-slate-500">{p.description}</p>
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-600">
                    {p.max_doctors} doctors · {p.max_staff} staff · {p.storage_gb} GB
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-900">{formatCurrency(p.monthly_price_cents)}</td>
                  <td className="px-4 py-3 text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleSavePlanPrice(p, p.monthly_price_cents + 1000)}
                    >
                      +$10.00
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Surface>

        <Surface className="overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Payment history</h2>
          </div>
          {payments.length === 0 ? (
            <EmptyState title="No payment records yet" description="Verified invoice and manual payment entries will appear here." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Hospital</th>
                  <th className="px-4 py-2.5">Amount</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Provider</th>
                  <th className="px-4 py-2.5">Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((pay) => (
                  <tr key={pay.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{pay.hospitals?.name || '—'}</td>
                    <td className="px-4 py-3 font-mono tabular-nums">{formatCurrency(pay.amount_cents)}</td>
                    <td className="px-4 py-3"><StatusText status={pay.status} /></td>
                    <td className="px-4 py-3 text-slate-600">{formatLabel(pay.provider)}</td>
                    <td className="px-4 py-3 font-mono text-slate-600">{formatDateTime(pay.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>
      </div>
    );
  }

  if (activeTab === 'audit') {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-600">Append-only audit records protected from edits and deletion.</p>
          <Select value={logOutcome} onChange={(e) => setLogOutcome(e.target.value)} className="w-40 h-8 text-xs">
            <option value="all">All outcomes</option>
            <option value="success">Success</option>
            <option value="denied">Denied</option>
            <option value="failure">Failure</option>
          </Select>
        </div>
        <Surface className="overflow-x-auto">
          {loading ? (
            <TableSkeleton rows={6} cols={5} />
          ) : logs.length === 0 ? (
            <EmptyState title="No audit events match this filter" description="Authentication, consent, clinical, and platform-owner actions are logged here." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Time</th>
                  <th className="px-4 py-2.5">Action</th>
                  <th className="px-4 py-2.5">Hospital</th>
                  <th className="px-4 py-2.5">Resource</th>
                  <th className="px-4 py-2.5">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">{formatDateTime(l.created_at)}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-900">{l.action}</td>
                    <td className="px-4 py-2.5 text-slate-600">{l.hospitals?.name || 'Platform'}</td>
                    <td className="px-4 py-2.5 text-slate-600">{l.resource_type}</td>
                    <td className="px-4 py-2.5"><StatusText status={l.outcome} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>
      </div>
    );
  }

  return (
    <Surface className="p-6 max-w-xl">
      <h2 className="text-sm font-semibold text-slate-900 mb-4">Platform rules & defaults</h2>
      {settings ? (
        <form onSubmit={handleSaveSettings} className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <Field label="Default trial (days)">
              <Input type="number" min={1} max={90} value={settings.default_trial_days} onChange={(e) => setSettings({ ...settings, default_trial_days: e.target.value })} />
            </Field>
            <Field label="Late fee (%)">
              <Input type="number" step="0.5" min={0} max={25} value={settings.late_fee_percent} onChange={(e) => setSettings({ ...settings, late_fee_percent: e.target.value })} />
            </Field>
            <Field label="Grace period (days)">
              <Input type="number" min={0} max={60} value={settings.grace_period_days} onChange={(e) => setSettings({ ...settings, grace_period_days: e.target.value })} />
            </Field>
          </div>
          <Field label="Support email">
            <Input type="email" value={settings.support_email || ''} onChange={(e) => setSettings({ ...settings, support_email: e.target.value })} />
          </Field>
          <Field label="Maintenance notice (optional)">
            <Input value={settings.maintenance_banner || ''} onChange={(e) => setSettings({ ...settings, maintenance_banner: e.target.value })} />
          </Field>
          <Button type="submit">Save platform settings</Button>
        </form>
      ) : (
        <p className="text-xs text-slate-500">Loading settings...</p>
      )}
    </Surface>
  );
}
