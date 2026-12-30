import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { Plus, Copy } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { formatCurrency, formatDate, formatDateTime, formatLabel } from '../../lib/utils';
import {
  Avatar,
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

export function ReceptionistDashboard({
  hospitalId,
  activeTab,
  onToast,
}: {
  hospitalId: string;
  activeTab: string;
  onToast: (type: 'success' | 'error', message: string) => void;
}) {
  const [overview, setOverview] = useState<any>(null);
  const [patients, setPatients] = useState<any[]>([]);
  const [doctors, setDoctors] = useState<any[]>([]);
  const [staff, setStaff] = useState<any[]>([]);
  const [invitations, setInvitations] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [medicines, setMedicines] = useState<any[]>([]);
  const [settingsData, setSettingsData] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  // Modals
  const [patientModal, setPatientModal] = useState(false);
  const [inviteModal, setInviteModal] = useState(false);
  const [deptModal, setDeptModal] = useState(false);
  const [issuedLink, setIssuedLink] = useState<string | null>(null);

  const [newPatient, setNewPatient] = useState({ fullName: '', email: '', phone: '', dateOfBirth: '', bloodGroup: '', allergies: '' });
  const [newInvite, setNewInvite] = useState({ fullName: '', email: '', roleCode: 'doctor', departmentId: '', expiresHours: 48 });
  const [newDept, setNewDept] = useState({ name: '', description: '' });

  async function loadData() {
    setLoading(true);
    try {
      if (activeTab === 'overview') {
        setOverview(await apiRequest('/api/hospital/overview', { hospitalId }));
      } else if (activeTab === 'patients') {
        const res = await apiRequest('/api/hospital/patients', { hospitalId });
        setPatients(res.patients || []);
      } else if (activeTab === 'staff') {
        const [sRes, iRes, dRes, docRes] = await Promise.all([
          apiRequest('/api/hospital/staff', { hospitalId }),
          apiRequest('/api/hospital/invitations', { hospitalId }),
          apiRequest('/api/hospital/departments', { hospitalId }),
          apiRequest('/api/hospital/doctors', { hospitalId }),
        ]);
        setStaff(sRes.staff || []);
        setInvitations(iRes.invitations || []);
        setDepartments(dRes.departments || []);
        setDoctors(docRes.doctors || []);
      } else if (activeTab === 'departments') {
        const res = await apiRequest('/api/hospital/departments', { hospitalId });
        setDepartments(res.departments || []);
      } else if (activeTab === 'appointments') {
        const res = await apiRequest('/api/hospital/appointments', { hospitalId });
        setAppointments(res.appointments || []);
      } else if (activeTab === 'pharmacy') {
        const res = await apiRequest('/api/hospital/medicines', { hospitalId });
        setMedicines(res.medicines || []);
      } else if (activeTab === 'settings') {
        setSettingsData(await apiRequest('/api/hospital/settings', { hospitalId }));
      } else if (activeTab === 'audit') {
        const res = await apiRequest('/api/hospital/audit-logs', { hospitalId });
        setLogs(res.logs || []);
      }
    } catch (err) {
      onToast('error', (err as ApiError).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, [hospitalId, activeTab]);

  async function handleAddPatient(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/hospital/patients', {
        method: 'POST',
        hospitalId,
        body: {
          fullName: newPatient.fullName,
          email: newPatient.email || undefined,
          phone: newPatient.phone || undefined,
          dateOfBirth: newPatient.dateOfBirth || undefined,
          bloodGroup: newPatient.bloodGroup || undefined,
          allergies: newPatient.allergies || undefined,
        },
      });
      setPatientModal(false);
      setNewPatient({ fullName: '', email: '', phone: '', dateOfBirth: '', bloodGroup: '', allergies: '' });
      onToast('success', 'Patient registered.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleCreateInvite(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest('/api/hospital/invitations', {
        method: 'POST',
        hospitalId,
        body: {
          fullName: newInvite.fullName,
          email: newInvite.email,
          roleCode: newInvite.roleCode,
          departmentId: newInvite.departmentId || null,
          expiresHours: Number(newInvite.expiresHours),
        },
      });
      const fullUrl = `${window.location.origin}${res.invitePath}`;
      setIssuedLink(fullUrl);
      setNewInvite({ fullName: '', email: '', roleCode: 'doctor', departmentId: '', expiresHours: 48 });
      onToast('success', 'Single-use invitation link created.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleAddDept(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/hospital/departments', {
        method: 'POST',
        hospitalId,
        body: newDept,
      });
      setDeptModal(false);
      setNewDept({ name: '', description: '' });
      onToast('success', 'Department added.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleRevokeInvite(id: string) {
    try {
      await apiRequest(`/api/hospital/invitations/${id}/revoke`, { method: 'POST', hospitalId });
      onToast('success', 'Invitation revoked.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleToggleStaff(membershipId: string, isActive: boolean) {
    try {
      await apiRequest(`/api/hospital/staff/${membershipId}`, {
        method: 'PATCH',
        hospitalId,
        body: { isActive: !isActive },
      });
      onToast('success', isActive ? 'Staff membership deactivated.' : 'Staff membership reactivated.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleApptStatus(id: string, status: string) {
    try {
      await apiRequest(`/api/hospital/appointments/${id}/status`, {
        method: 'PATCH',
        hospitalId,
        body: { status },
      });
      onToast('success', `Appointment marked ${status}.`);
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settingsData) return;
    try {
      await apiRequest('/api/hospital/settings', {
        method: 'PATCH',
        hospitalId,
        body: {
          contact_number: settingsData.hospital.contact_number,
          address: settingsData.hospital.address,
          city: settingsData.hospital.city,
          country: settingsData.hospital.country,
          appointment_slot_minutes: Number(settingsData.settings?.appointment_slot_minutes || 30),
          default_low_stock_threshold: Number(settingsData.settings?.default_low_stock_threshold || 15),
        },
      });
      onToast('success', 'Hospital settings saved.');
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  if (activeTab === 'overview') {
    return (
      <div className="space-y-6">
        <Surface>
          <div className="grid grid-cols-2 lg:grid-cols-4 border-b border-slate-200">
            <StatCell label="Patients" value={overview?.counts?.patients ?? '—'} />
            <StatCell label="Active doctors" value={overview?.counts?.doctors ?? '—'} />
            <StatCell label="Pharmacists" value={overview?.counts?.pharmacists ?? '—'} />
            <StatCell label="Pending appointments" value={overview?.counts?.pendingAppointments ?? '—'} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4">
            <StatCell label="Confirmed appointments" value={overview?.counts?.confirmedAppointments ?? '—'} />
            <StatCell label="Completed" value={overview?.counts?.completedAppointments ?? '—'} />
            <StatCell label="Low / out-of-stock meds" value={overview?.counts?.lowStockMedicines ?? '—'} />
            <StatCell
              label="Subscription"
              value={overview?.subscription ? formatLabel(overview.subscription.status) : '—'}
              note={overview?.subscription?.trial_ends_at ? `Trial ends ${formatDate(overview.subscription.trial_ends_at)}` : undefined}
            />
          </div>
        </Surface>

        <Surface className="p-5">
          <h2 className="text-sm font-semibold text-slate-900">Appointments by status</h2>
          <p className="text-xs text-slate-500 mb-4">Isolated operational count for this hospital only.</p>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={overview?.appointmentChart || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="status" tick={{ fontSize: 12, fill: '#475569' }} axisLine={{ stroke: '#CBD5E1' }} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ fontSize: 12, borderColor: '#CBD5E1', borderRadius: 6 }} />
                <Bar dataKey="count" fill="#0D9488" radius={[4, 4, 0, 0]} maxBarSize={44} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Surface>
      </div>
    );
  }

  if (activeTab === 'patients') {
    return (
      <div className="space-y-4">
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setPatientModal(true)}>
            <Plus className="h-3.5 w-3.5" /> Register patient
          </Button>
        </div>
        <Surface className="overflow-x-auto">
          {loading ? (
            <TableSkeleton rows={4} cols={5} />
          ) : patients.length === 0 ? (
            <EmptyState
              title="No patients registered yet"
              description="Register walk-in patients here or allow patients to connect via their global Hosorter account."
              action={<Button size="sm" onClick={() => setPatientModal(true)}>Register first patient</Button>}
            />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Patient</th>
                  <th className="px-4 py-2.5">MRN</th>
                  <th className="px-4 py-2.5">Contact</th>
                  <th className="px-4 py-2.5">Blood group</th>
                  <th className="px-4 py-2.5">Registered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {patients.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 flex items-center gap-2.5">
                      <Avatar name={p.full_name} size="sm" />
                      <span className="font-medium text-slate-900">{p.full_name}</span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600">{p.mrn}</td>
                    <td className="px-4 py-3 text-slate-600">{p.phone || p.email || '—'}</td>
                    <td className="px-4 py-3 font-mono text-slate-700">{p.blood_group || '—'}</td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-500">{formatDate(p.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>

        <Modal open={patientModal} onClose={() => setPatientModal(false)} title="Register hospital patient">
          <form onSubmit={handleAddPatient} className="space-y-3">
            <Field label="Full name"><Input required value={newPatient.fullName} onChange={(e) => setNewPatient({ ...newPatient, fullName: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Email"><Input type="email" value={newPatient.email} onChange={(e) => setNewPatient({ ...newPatient, email: e.target.value })} /></Field>
              <Field label="Phone"><Input value={newPatient.phone} onChange={(e) => setNewPatient({ ...newPatient, phone: e.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Date of birth"><Input type="date" value={newPatient.dateOfBirth} onChange={(e) => setNewPatient({ ...newPatient, dateOfBirth: e.target.value })} /></Field>
              <Field label="Blood group">
                <Select value={newPatient.bloodGroup} onChange={(e) => setNewPatient({ ...newPatient, bloodGroup: e.target.value })}>
                  <option value="">Unknown</option>
                  {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((bg) => (
                    <option key={bg} value={bg}>{bg}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="Known allergies"><Input value={newPatient.allergies} onChange={(e) => setNewPatient({ ...newPatient, allergies: e.target.value })} /></Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setPatientModal(false)}>Cancel</Button>
              <Button type="submit">Save patient</Button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  if (activeTab === 'staff') {
    return (
      <div className="space-y-6">
        <div className="flex justify-end">
          <Button size="sm" onClick={() => { setIssuedLink(null); setInviteModal(true); }}>
            <Plus className="h-3.5 w-3.5" /> Invite staff member
          </Button>
        </div>

        <Surface className="overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Active staff & doctors</h2>
            <p className="text-[11px] text-slate-500">Hospital administrators cannot assign platform Super Admin privileges.</p>
          </div>
          {staff.length === 0 ? (
            <EmptyState title="No staff members yet" description="Send a secure single-use invitation link to onboard doctors or pharmacists." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Name</th>
                  <th className="px-4 py-2.5">Role</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staff.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{m.profiles?.full_name || 'Staff'}</p>
                      <p className="text-[11px] text-slate-500">{m.profiles?.email}</p>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{formatLabel(m.role_code)}</td>
                    <td className="px-4 py-3"><StatusText status={m.is_active ? 'active' : 'suspended'} /></td>
                    <td className="px-4 py-3 text-right">
                      <Button variant="outline" size="sm" onClick={() => handleToggleStaff(m.id, m.is_active)}>
                        {m.is_active ? 'Deactivate' : 'Reactivate'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>

        <Surface className="overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Pending & past invitations</h2>
          </div>
          {invitations.length === 0 ? (
            <EmptyState title="No invitations sent" description="Time-limited invitation links let staff set their own passwords securely." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Invitee</th>
                  <th className="px-4 py-2.5">Role</th>
                  <th className="px-4 py-2.5">Expires</th>
                  <th className="px-4 py-2.5">State</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invitations.map((inv) => {
                  const state = inv.revoked_at
                    ? 'cancelled'
                    : inv.used_at
                    ? 'completed'
                    : new Date(inv.expires_at) <= new Date()
                    ? 'expired'
                    : 'pending';
                  return (
                    <tr key={inv.id}>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{inv.full_name}</p>
                        <p className="text-[11px] text-slate-500">{inv.email}</p>
                      </td>
                      <td className="px-4 py-3">{formatLabel(inv.role_code)}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-600">{formatDateTime(inv.expires_at)}</td>
                      <td className="px-4 py-3"><StatusText status={state} /></td>
                      <td className="px-4 py-3 text-right">
                        {state === 'pending' && (
                          <Button variant="ghost" size="sm" className="text-red-700" onClick={() => handleRevokeInvite(inv.id)}>
                            Revoke
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Surface>

        <Modal open={inviteModal} onClose={() => setInviteModal(false)} title="Invite staff member">
          {issuedLink ? (
            <div className="space-y-4">
              <p className="text-xs text-slate-700">
                Copy this single-use invitation link now. Only its SHA-256 hash is stored in the database, so this link cannot be shown again.
              </p>
              <div className="flex gap-2">
                <Input readOnly value={issuedLink} className="font-mono text-xs" />
                <Button
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard.writeText(issuedLink);
                    onToast('success', 'Invitation link copied.');
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => setInviteModal(false)}>Done</Button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCreateInvite} className="space-y-3">
              <Field label="Full name"><Input required value={newInvite.fullName} onChange={(e) => setNewInvite({ ...newInvite, fullName: e.target.value })} /></Field>
              <Field label="Work email"><Input required type="email" value={newInvite.email} onChange={(e) => setNewInvite({ ...newInvite, email: e.target.value })} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Role">
                  <Select value={newInvite.roleCode} onChange={(e) => setNewInvite({ ...newInvite, roleCode: e.target.value })}>
                    <option value="doctor">Doctor</option>
                    <option value="pharmacist">Pharmacist</option>
                    <option value="receptionist">Receptionist</option>
                  </Select>
                </Field>
                <Field label="Link expires (hours)">
                  <Input type="number" min={1} max={168} value={newInvite.expiresHours} onChange={(e) => setNewInvite({ ...newInvite, expiresHours: Number(e.target.value) })} />
                </Field>
              </div>
              {newInvite.roleCode === 'doctor' && (
                <Field label="Department (optional)">
                  <Select value={newInvite.departmentId} onChange={(e) => setNewInvite({ ...newInvite, departmentId: e.target.value })}>
                    <option value="">Unassigned</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </Select>
                </Field>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => setInviteModal(false)}>Cancel</Button>
                <Button type="submit">Generate invitation link</Button>
              </div>
            </form>
          )}
        </Modal>
      </div>
    );
  }

  if (activeTab === 'departments') {
    return (
      <div className="space-y-4">
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setDeptModal(true)}>
            <Plus className="h-3.5 w-3.5" /> Add department
          </Button>
        </div>
        <Surface className="overflow-x-auto">
          {departments.length === 0 ? (
            <EmptyState title="No departments configured" description="Add clinical departments such as Cardiology, Pediatrics, or Orthopedics." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Department</th>
                  <th className="px-4 py-2.5">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {departments.map((d) => (
                  <tr key={d.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{d.name}</td>
                    <td className="px-4 py-3 text-slate-600">{d.description || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>
        <Modal open={deptModal} onClose={() => setDeptModal(false)} title="Add department">
          <form onSubmit={handleAddDept} className="space-y-3">
            <Field label="Department name"><Input required value={newDept.name} onChange={(e) => setNewDept({ ...newDept, name: e.target.value })} /></Field>
            <Field label="Description"><Input value={newDept.description} onChange={(e) => setNewDept({ ...newDept, description: e.target.value })} /></Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setDeptModal(false)}>Cancel</Button>
              <Button type="submit">Create</Button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  if (activeTab === 'appointments') {
    return (
      <Surface className="overflow-x-auto">
        {appointments.length === 0 ? (
          <EmptyState title="No appointments yet" description="Scheduled and pending patient appointments will appear here." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Date & time</th>
                <th className="px-4 py-2.5">Patient</th>
                <th className="px-4 py-2.5">Doctor</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {appointments.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-700">
                    {a.appointment_date} · {String(a.start_time).slice(0, 5)}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-900">{a.patient_profiles?.full_name || '—'}</td>
                  <td className="px-4 py-3 text-slate-700">{a.doctor_profiles?.full_name || '—'}</td>
                  <td className="px-4 py-3"><StatusText status={a.status} /></td>
                  <td className="px-4 py-3 text-right space-x-1">
                    {a.status === 'pending' && (
                      <>
                        <Button variant="outline" size="sm" onClick={() => handleApptStatus(a.id, 'confirmed')}>Confirm</Button>
                        <Button variant="ghost" size="sm" className="text-red-700" onClick={() => handleApptStatus(a.id, 'cancelled')}>Cancel</Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Surface>
    );
  }

  if (activeTab === 'pharmacy') {
    return (
      <Surface className="overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Medicine stock visibility (read-only)</h2>
        </div>
        {medicines.length === 0 ? (
          <EmptyState title="No medicines in inventory" description="Pharmacists manage the medicine catalogue and stock adjustments." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Medicine</th>
                <th className="px-4 py-2.5">Quantity</th>
                <th className="px-4 py-2.5">Price</th>
                <th className="px-4 py-2.5">Expiry</th>
                <th className="px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {medicines.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{m.name}</td>
                  <td className="px-4 py-3 font-mono tabular-nums">{m.stock_quantity}</td>
                  <td className="px-4 py-3 font-mono tabular-nums">{formatCurrency(m.unit_price_cents)}</td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-600">{m.expiry_date}</td>
                  <td className="px-4 py-3"><StatusText status={m.computed_status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Surface>
    );
  }

  if (activeTab === 'audit') {
    return (
      <Surface className="overflow-x-auto">
        {logs.length === 0 ? (
          <EmptyState title="No activity logged yet" description="Scoped activity events for this hospital appear here." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Time</th>
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Resource</th>
                <th className="px-4 py-2.5">Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">{formatDateTime(l.created_at)}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-900">{l.action}</td>
                  <td className="px-4 py-2.5 text-slate-600">{l.resource_type}</td>
                  <td className="px-4 py-2.5"><StatusText status={l.outcome} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Surface>
    );
  }

  return (
    <Surface className="p-6 max-w-xl">
      <h2 className="text-sm font-semibold text-slate-900 mb-4">Hospital profile & settings</h2>
      {settingsData?.hospital ? (
        <form onSubmit={handleSaveSettings} className="space-y-3">
          <Field label="Contact number">
            <Input
              value={settingsData.hospital.contact_number}
              onChange={(e) => setSettingsData({ ...settingsData, hospital: { ...settingsData.hospital, contact_number: e.target.value } })}
            />
          </Field>
          <Field label="Address">
            <Input
              value={settingsData.hospital.address}
              onChange={(e) => setSettingsData({ ...settingsData, hospital: { ...settingsData.hospital, address: e.target.value } })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="City">
              <Input
                value={settingsData.hospital.city}
                onChange={(e) => setSettingsData({ ...settingsData, hospital: { ...settingsData.hospital, city: e.target.value } })}
              />
            </Field>
            <Field label="Country">
              <Input
                value={settingsData.hospital.country}
                onChange={(e) => setSettingsData({ ...settingsData, hospital: { ...settingsData.hospital, country: e.target.value } })}
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-2">
            <Field label="Default slot duration (mins)">
              <Input
                type="number"
                min={10}
                max={120}
                value={settingsData.settings?.appointment_slot_minutes ?? 30}
                onChange={(e) =>
                  setSettingsData({
                    ...settingsData,
                    settings: { ...settingsData.settings, appointment_slot_minutes: e.target.value },
                  })
                }
              />
            </Field>
            <Field label="Default low-stock threshold">
              <Input
                type="number"
                min={0}
                value={settingsData.settings?.default_low_stock_threshold ?? 15}
                onChange={(e) =>
                  setSettingsData({
                    ...settingsData,
                    settings: { ...settingsData.settings, default_low_stock_threshold: e.target.value },
                  })
                }
              />
            </Field>
          </div>
          <Button type="submit" className="mt-2">Save hospital settings</Button>
        </form>
      ) : (
        <p className="text-xs text-slate-500">Loading settings...</p>
      )}
    </Surface>
  );
}
