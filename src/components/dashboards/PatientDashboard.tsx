import React, { useEffect, useState } from 'react';
import { Pill, FileText, ShieldCheck } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { formatCurrency, formatDate, formatDateTime } from '../../lib/utils';
import type { Membership } from '../../types';
import {
  Avatar,
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  StatusText,
  Surface,
  Textarea,
} from '../ui/Primitives';

export function PatientDashboard({
  hospitalId,
  memberships,
  activeTab,
  onToast,
  onRefreshSession,
}: {
  hospitalId: string | null;
  memberships: Membership[];
  activeTab: string;
  onToast: (type: 'success' | 'error', message: string) => void;
  onRefreshSession: () => void;
}) {
  const [directory, setDirectory] = useState<any[]>([]);
  const [doctors, setDoctors] = useState<any[]>([]);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [records, setRecords] = useState<any[]>([]);
  const [prescriptions, setPrescriptions] = useState<any[]>([]);
  const [documents, setDocuments] = useState<any[]>([]);
  const [medicines, setMedicines] = useState<any[]>([]);
  const [consents, setConsents] = useState<any[]>([]);

  // Booking wizard
  const [selectedDoctorId, setSelectedDoctorId] = useState('');
  const [selectedDate, setSelectedDate] = useState('');
  const [slots, setSlots] = useState<Array<{ start_time: string; end_time: string; available: boolean }>>([]);
  const [selectedSlot, setSelectedSlot] = useState<{ start_time: string; end_time: string } | null>(null);
  const [reason, setReason] = useState('');

  // Consent modal
  const [consentModal, setConsentModal] = useState(false);
  const [consentForm, setConsentForm] = useState({
    sourceHospitalId: '',
    targetHospitalId: '',
    purpose: '',
    durationDays: 30,
  });

  const patientMemberships = memberships.filter((m) => m.role_code === 'patient');

  async function loadData() {
    try {
      if (activeTab === 'hospitals') {
        const res = await apiRequest('/api/patient/hospitals/directory');
        setDirectory(res.hospitals || []);
      } else if (activeTab === 'consents') {
        const [cRes, hRes] = await Promise.all([
          apiRequest('/api/patient/consents'),
          apiRequest('/api/patient/hospitals/directory'),
        ]);
        setConsents(cRes.consents || []);
        setDirectory(hRes.hospitals || []);
      } else if (hospitalId) {
        if (activeTab === 'book') {
          const res = await apiRequest('/api/hospital/doctors', { hospitalId });
          setDoctors(res.doctors || []);
        } else if (activeTab === 'appointments') {
          const res = await apiRequest('/api/hospital/appointments', { hospitalId });
          setAppointments(res.appointments || []);
        } else if (activeTab === 'records') {
          const [rRes, rxRes, dRes] = await Promise.all([
            apiRequest('/api/hospital/medical-records', { hospitalId }),
            apiRequest('/api/hospital/prescriptions', { hospitalId }),
            apiRequest('/api/files/private', { hospitalId }),
          ]);
          setRecords(rRes.records || []);
          setPrescriptions(rxRes.prescriptions || []);
          setDocuments(dRes.documents || []);
        } else if (activeTab === 'medicines') {
          const res = await apiRequest('/api/hospital/medicines', { hospitalId });
          setMedicines(res.medicines || []);
        }
      }
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  useEffect(() => {
    loadData();
  }, [hospitalId, activeTab]);

  useEffect(() => {
    if (!hospitalId || !selectedDoctorId || !selectedDate) {
      setSlots([]);
      return;
    }
    apiRequest(`/api/hospital/doctors/${selectedDoctorId}/slots?date=${selectedDate}`, { hospitalId })
      .then((res) => setSlots(res.slots || []))
      .catch(() => setSlots([]));
  }, [hospitalId, selectedDoctorId, selectedDate]);

  async function handleConnectHospital(hId: string) {
    try {
      await apiRequest(`/api/patient/hospitals/${hId}/connect`, { method: 'POST', body: {} });
      onToast('success', 'Connected to hospital. Switch context in the sidebar to book appointments.');
      onRefreshSession();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleBookAppointment(e: React.FormEvent) {
    e.preventDefault();
    if (!hospitalId || !selectedDoctorId || !selectedSlot || !selectedDate) return;
    try {
      await apiRequest('/api/hospital/appointments', {
        method: 'POST',
        hospitalId,
        body: {
          doctorId: selectedDoctorId,
          appointmentDate: selectedDate,
          startTime: selectedSlot.start_time,
          endTime: selectedSlot.end_time,
          reason,
        },
      });
      setSelectedSlot(null);
      setReason('');
      onToast('success', 'Appointment request submitted.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleCancelAppt(id: string) {
    if (!hospitalId) return;
    try {
      await apiRequest(`/api/hospital/appointments/${id}/status`, {
        method: 'PATCH',
        hospitalId,
        body: { status: 'cancelled' },
      });
      onToast('success', 'Appointment cancelled.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleGrantConsent(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/patient/consents', {
        method: 'POST',
        body: {
          sourceHospitalId: consentForm.sourceHospitalId,
          targetHospitalId: consentForm.targetHospitalId,
          scope: ['medical_records', 'prescriptions', 'documents'],
          purpose: consentForm.purpose,
          durationDays: Number(consentForm.durationDays),
        },
      });
      setConsentModal(false);
      setConsentForm({ sourceHospitalId: '', targetHospitalId: '', purpose: '', durationDays: 30 });
      onToast('success', 'Cross-hospital consent granted and logged.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleRevokeConsent(id: string) {
    try {
      await apiRequest(`/api/patient/consents/${id}/revoke`, { method: 'POST' });
      onToast('success', 'Consent revoked immediately.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function openPrivateDocument(docId: string) {
    try {
      const res = await apiRequest(`/api/files/private/${docId}/signed-url`);
      const anchor = document.createElement('a');
      anchor.href = res.signedUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.click();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  if (activeTab === 'hospitals') {
    const connectedIds = new Set(patientMemberships.map((m) => m.hospital_id));
    return (
      <Surface className="overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Registered hospitals</h2>
          <p className="text-[11px] text-slate-500">Connect your global Hosorter account to multiple hospitals. Records stay strictly isolated per hospital.</p>
        </div>
        {directory.length === 0 ? (
          <EmptyState title="No hospitals available yet" description="Active hospitals registered on Hosorter will appear here." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Hospital</th>
                <th className="px-4 py-2.5">Location</th>
                <th className="px-4 py-2.5">Contact</th>
                <th className="px-4 py-2.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {directory.map((h) => (
                <tr key={h.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{h.name}</td>
                  <td className="px-4 py-3 text-slate-600">{h.city}, {h.country}</td>
                  <td className="px-4 py-3 text-slate-600">{h.contact_number}</td>
                  <td className="px-4 py-3 text-right">
                    {connectedIds.has(h.id) ? (
                      <span className="text-xs font-medium text-emerald-700">Connected</span>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => handleConnectHospital(h.id)}>Connect</Button>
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

  if (activeTab === 'consents') {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <ShieldCheck className="h-4 w-4 text-[#0F52BA]" />
            <span>Hospitals never access each other's records without your explicit, revocable consent.</span>
          </div>
          <Button size="sm" onClick={() => setConsentModal(true)} disabled={patientMemberships.length === 0}>
            Grant consent
          </Button>
        </div>

        <Surface className="overflow-x-auto">
          {consents.length === 0 ? (
            <EmptyState title="No active sharing grants" description="Grant time-limited read access only when visiting a second hospital." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Source</th>
                  <th className="px-4 py-2.5">Target hospital</th>
                  <th className="px-4 py-2.5">Purpose</th>
                  <th className="px-4 py-2.5">Expires</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {consents.map((c) => {
                  const isActive = !c.revoked_at && new Date(c.expires_at) > new Date();
                  return (
                    <tr key={c.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{c.source_hospital?.name}</td>
                      <td className="px-4 py-3 text-slate-700">{c.target_hospital?.name}</td>
                      <td className="px-4 py-3 text-slate-600">{c.purpose}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-600">{formatDate(c.expires_at)}</td>
                      <td className="px-4 py-3 text-right">
                        {isActive ? (
                          <Button variant="ghost" size="sm" className="text-red-700" onClick={() => handleRevokeConsent(c.id)}>Revoke</Button>
                        ) : (
                          <StatusText status={c.revoked_at ? 'cancelled' : 'expired'} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Surface>

        <Modal open={consentModal} onClose={() => setConsentModal(false)} title="Grant cross-hospital record consent">
          <form onSubmit={handleGrantConsent} className="space-y-3">
            <Field label="Share records FROM">
              <Select required value={consentForm.sourceHospitalId} onChange={(e) => setConsentForm({ ...consentForm, sourceHospitalId: e.target.value })}>
                <option value="">Select your connected hospital</option>
                {patientMemberships.map((m) => <option key={m.hospital_id} value={m.hospital_id}>{m.hospital_name}</option>)}
              </Select>
            </Field>
            <Field label="Allow doctors AT">
              <Select required value={consentForm.targetHospitalId} onChange={(e) => setConsentForm({ ...consentForm, targetHospitalId: e.target.value })}>
                <option value="">Select receiving hospital</option>
                {directory.filter((h) => h.id !== consentForm.sourceHospitalId).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
              </Select>
            </Field>
            <Field label="Purpose"><Input required placeholder="Second opinion consultation" value={consentForm.purpose} onChange={(e) => setConsentForm({ ...consentForm, purpose: e.target.value })} /></Field>
            <Field label="Duration (days)"><Input required type="number" min={1} max={180} value={consentForm.durationDays} onChange={(e) => setConsentForm({ ...consentForm, durationDays: Number(e.target.value) })} /></Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setConsentModal(false)}>Cancel</Button>
              <Button type="submit">Grant read consent</Button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  if (!hospitalId) {
    return (
      <Surface>
        <EmptyState
          title="Connect to a hospital first"
          description="Open My Hospitals to connect your global account to a registered clinic or hospital."
        />
      </Surface>
    );
  }

  if (activeTab === 'book') {
    return (
      <Surface className="p-6 max-w-2xl space-y-5">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Book an appointment</h2>
          <p className="text-xs text-slate-500">Available slots are verified live against doctor schedules to prevent double booking.</p>
        </div>
        <form onSubmit={handleBookAppointment} className="space-y-4">
          <Field label="Select doctor">
            <Select required value={selectedDoctorId} onChange={(e) => { setSelectedDoctorId(e.target.value); setSelectedSlot(null); }}>
              <option value="">Choose a doctor</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.full_name} {d.specialization ? `— ${d.specialization}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Appointment date">
            <Input required type="date" min={new Date().toISOString().slice(0, 10)} value={selectedDate} onChange={(e) => { setSelectedDate(e.target.value); setSelectedSlot(null); }} />
          </Field>

          {selectedDoctorId && selectedDate && (
            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-700">Available slots</span>
              {slots.length === 0 ? (
                <p className="text-xs text-slate-500">No consultation windows scheduled for this day.</p>
              ) : (
                <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                  {slots.map((s) => (
                    <button
                      key={s.start_time}
                      type="button"
                      disabled={!s.available}
                      onClick={() => setSelectedSlot(s)}
                      className={`rounded border px-2 py-1.5 font-mono text-xs tabular-nums transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        selectedSlot?.start_time === s.start_time
                          ? 'border-[#0F52BA] bg-[#0F52BA] text-white'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-[#0F52BA]'
                      }`}
                    >
                      {s.start_time}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <Field label="Reason for visit">
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Brief description of symptoms or follow-up" />
          </Field>
          <Button type="submit" disabled={!selectedSlot}>Submit appointment request</Button>
        </form>
      </Surface>
    );
  }

  if (activeTab === 'appointments') {
    return (
      <Surface className="overflow-x-auto">
        {appointments.length === 0 ? (
          <EmptyState title="No appointments booked" description="Use Book Appointment to request a time slot with a doctor." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Date & time</th>
                <th className="px-4 py-2.5">Doctor</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {appointments.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-3 font-mono tabular-nums">{a.appointment_date} · {String(a.start_time).slice(0, 5)}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">{a.doctor_profiles?.full_name}</td>
                  <td className="px-4 py-3"><StatusText status={a.status} /></td>
                  <td className="px-4 py-3 text-right">
                    {['pending', 'confirmed'].includes(a.status) && (
                      <Button variant="ghost" size="sm" className="text-red-700" onClick={() => handleCancelAppt(a.id)}>Cancel</Button>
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

  if (activeTab === 'records') {
    return (
      <div className="space-y-6">
        <Surface className="divide-y divide-slate-100">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Your medical records</h2>
          </div>
          {records.length === 0 ? (
            <EmptyState title="No medical records yet" description="Doctor consultation summaries for this hospital appear here." />
          ) : (
            records.map((r) => (
              <div key={r.id} className="p-4 text-xs">
                <p className="font-medium text-slate-900">{r.title}</p>
                <p className="text-slate-600 mt-0.5">{r.summary}</p>
                <p className="text-[11px] text-slate-400 mt-1">Dr. {r.doctor_profiles?.full_name} · {formatDateTime(r.recorded_at)}</p>
              </div>
            ))
          )}
        </Surface>

        <Surface className="divide-y divide-slate-100">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Prescriptions</h2>
          </div>
          {prescriptions.length === 0 ? (
            <EmptyState title="No prescriptions yet" description="Active prescriptions issued at this hospital appear here." />
          ) : (
            prescriptions.map((rx) => (
              <div key={rx.id} className="p-4 text-xs space-y-1">
                <p className="font-medium text-slate-900">Dr. {rx.doctor_profiles?.full_name} · {formatDate(rx.issued_at)}</p>
                <ul className="text-slate-700 space-y-0.5">
                  {(rx.prescription_items || []).map((it: any) => (
                    <li key={it.id}>{it.medicine_name} — {it.dosage} · {it.frequency} · {it.duration}</li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </Surface>

        <Surface className="p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Private documents</h2>
          {documents.length === 0 ? (
            <p className="text-xs text-slate-500">No private lab reports or files uploaded yet.</p>
          ) : (
            documents.map((doc) => (
              <div key={doc.id} className="flex items-center justify-between text-xs border-t border-slate-100 pt-2">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-slate-400" />
                  <span>{doc.original_filename}</span>
                </div>
                <Button variant="outline" size="sm" onClick={() => openPrivateDocument(doc.id)}>Open (120s link)</Button>
              </div>
            ))
          )}
        </Surface>
      </div>
    );
  }

  return (
    <Surface className="overflow-x-auto">
      <div className="px-4 py-3 border-b border-slate-200">
        <h2 className="text-sm font-semibold text-slate-900">Hospital medicine catalogue</h2>
        <p className="text-[11px] text-slate-500">Availability and pricing reference only. Online purchasing and delivery are not offered.</p>
      </div>
      {medicines.length === 0 ? (
        <EmptyState title="No medicines listed" description="Available pharmacy inventory for this hospital appears here." />
      ) : (
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="px-4 py-2.5">Medicine</th>
              <th className="px-4 py-2.5">Description</th>
              <th className="px-4 py-2.5">Price</th>
              <th className="px-4 py-2.5">Availability</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {medicines.map((m) => (
              <tr key={m.id}>
                <td className="px-4 py-3 flex items-center gap-2.5">
                  {m.image_url ? (
                    <img src={m.image_url} alt={m.name} referrerPolicy="no-referrer" className="h-8 w-8 rounded border border-slate-200 object-cover shrink-0" />
                  ) : (
                    <Pill className="h-4 w-4 text-slate-400 shrink-0" />
                  )}
                  <span className="font-medium text-slate-900">{m.name}</span>
                </td>
                <td className="px-4 py-3 text-slate-600">{m.description || '—'}</td>
                <td className="px-4 py-3 font-mono tabular-nums">{formatCurrency(m.unit_price_cents)}</td>
                <td className="px-4 py-3"><StatusText status={m.computed_status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Surface>
  );
}
