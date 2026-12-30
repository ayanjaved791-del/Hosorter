import React, { useEffect, useState } from 'react';
import { Plus, FileText } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { DAYS_OF_WEEK, formatDate, formatDateTime } from '../../lib/utils';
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

export function DoctorDashboard({
  hospitalId,
  activeTab,
  onToast,
}: {
  hospitalId: string;
  activeTab: string;
  onToast: (type: 'success' | 'error', message: string) => void;
}) {
  const [appointments, setAppointments] = useState<any[]>([]);
  const [patients, setPatients] = useState<any[]>([]);
  const [records, setRecords] = useState<any[]>([]);
  const [prescriptions, setPrescriptions] = useState<any[]>([]);
  const [documents, setDocuments] = useState<any[]>([]);
  const [consented, setConsented] = useState<{ consents: any[]; records: any[]; prescriptions: any[] }>({
    consents: [],
    records: [],
    prescriptions: [],
  });
  const [myDoctor, setMyDoctor] = useState<any>(null);

  const [consultModal, setConsultModal] = useState<any>(null);
  const [rxModal, setRxModal] = useState(false);
  const [slotForm, setSlotForm] = useState({ dayOfWeek: 1, startTime: '09:00', endTime: '17:00', slotMinutes: 30 });
  const [consultForm, setConsultForm] = useState({
    chiefComplaint: '',
    examinationNotes: '',
    treatmentPlan: '',
    diagnosisName: '',
    icdCode: '',
    severity: 'moderate',
  });
  const [rxForm, setRxForm] = useState({
    patientId: '',
    notes: '',
    medicineName: '',
    dosage: '',
    frequency: '',
    duration: '',
  });
  const [uploadPatientId, setUploadPatientId] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  async function loadData() {
    try {
      if (activeTab === 'appointments') {
        const res = await apiRequest('/api/hospital/appointments', { hospitalId });
        setAppointments(res.appointments || []);
      } else if (activeTab === 'patients') {
        const [pRes, rRes, dRes] = await Promise.all([
          apiRequest('/api/hospital/patients', { hospitalId }),
          apiRequest('/api/hospital/medical-records', { hospitalId }),
          apiRequest('/api/files/private', { hospitalId }),
        ]);
        setPatients(pRes.patients || []);
        setRecords(rRes.records || []);
        setDocuments(dRes.documents || []);
      } else if (activeTab === 'prescriptions') {
        const [rxRes, pRes] = await Promise.all([
          apiRequest('/api/hospital/prescriptions', { hospitalId }),
          apiRequest('/api/hospital/patients', { hospitalId }),
        ]);
        setPrescriptions(rxRes.prescriptions || []);
        setPatients(pRes.patients || []);
      } else if (activeTab === 'consented') {
        const res = await apiRequest('/api/doctor/consented-records', { hospitalId });
        setConsented(res);
      } else if (activeTab === 'profile') {
        const res = await apiRequest('/api/hospital/doctors/me', { hospitalId });
        setMyDoctor(res.doctor || null);
      }
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  useEffect(() => {
    loadData();
  }, [hospitalId, activeTab]);

  async function updateAppt(id: string, status: string) {
    try {
      await apiRequest(`/api/hospital/appointments/${id}/status`, {
        method: 'PATCH',
        hospitalId,
        body: { status },
      });
      onToast('success', `Appointment ${status}.`);
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function submitConsultation(e: React.FormEvent) {
    e.preventDefault();
    if (!consultModal) return;
    try {
      await apiRequest('/api/hospital/consultations', {
        method: 'POST',
        hospitalId,
        body: {
          appointmentId: consultModal.id,
          patientId: consultModal.patient_id,
          ...consultForm,
          icdCode: consultForm.icdCode || undefined,
          diagnosisName: consultForm.diagnosisName || undefined,
        },
      });
      setConsultModal(null);
      setConsultForm({ chiefComplaint: '', examinationNotes: '', treatmentPlan: '', diagnosisName: '', icdCode: '', severity: 'moderate' });
      onToast('success', 'Consultation notes and diagnosis recorded.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function submitPrescription(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/hospital/prescriptions', {
        method: 'POST',
        hospitalId,
        body: {
          patientId: rxForm.patientId,
          notes: rxForm.notes,
          items: [
            {
              medicineName: rxForm.medicineName,
              dosage: rxForm.dosage,
              frequency: rxForm.frequency,
              duration: rxForm.duration,
            },
          ],
        },
      });
      setRxModal(false);
      setRxForm({ patientId: '', notes: '', medicineName: '', dosage: '', frequency: '', duration: '' });
      onToast('success', 'Prescription issued.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleUploadDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadFile || !uploadPatientId) return;
    try {
      const fd = new FormData();
      fd.append('file', uploadFile);
      fd.append('patientId', uploadPatientId);
      fd.append('documentType', 'lab_report');
      await apiRequest('/api/files/upload-private', {
        method: 'POST',
        hospitalId,
        body: fd,
        isFormData: true,
      });
      setUploadFile(null);
      onToast('success', 'Medical document uploaded to private encrypted storage.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function openPrivateDocument(docId: string) {
    try {
      const res = await apiRequest(`/api/files/private/${docId}/signed-url`);
      onToast('success', `Short-lived link issued (valid ${res.expiresInSeconds}s).`);
      const anchor = document.createElement('a');
      anchor.href = res.signedUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.click();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleAddSlot(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/hospital/doctors/me/availability', {
        method: 'POST',
        hospitalId,
        body: {
          dayOfWeek: Number(slotForm.dayOfWeek),
          startTime: slotForm.startTime,
          endTime: slotForm.endTime,
          slotMinutes: Number(slotForm.slotMinutes),
        },
      });
      onToast('success', 'Consultation timing added.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!myDoctor) return;
    try {
      await apiRequest('/api/hospital/doctors/me', {
        method: 'PATCH',
        hospitalId,
        body: {
          full_name: myDoctor.full_name,
          qualifications: myDoctor.qualifications,
          specialization: myDoctor.specialization,
          years_experience: Number(myDoctor.years_experience || 0),
          biography: myDoctor.biography,
        },
      });
      onToast('success', 'Doctor profile updated.');
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  if (activeTab === 'appointments') {
    return (
      <div className="space-y-4">
        <Surface className="overflow-x-auto">
          {appointments.length === 0 ? (
            <EmptyState title="No appointments assigned" description="Incoming patient booking requests will appear here." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Date & time</th>
                  <th className="px-4 py-2.5">Patient</th>
                  <th className="px-4 py-2.5">Reason</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {appointments.map((a) => (
                  <tr key={a.id}>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-700">{a.appointment_date} · {String(a.start_time).slice(0, 5)}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{a.patient_profiles?.full_name || '—'}</td>
                    <td className="px-4 py-3 text-slate-600">{a.reason || '—'}</td>
                    <td className="px-4 py-3"><StatusText status={a.status} /></td>
                    <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                      {a.status === 'pending' && (
                        <>
                          <Button variant="outline" size="sm" onClick={() => updateAppt(a.id, 'confirmed')}>Accept</Button>
                          <Button variant="ghost" size="sm" className="text-red-700" onClick={() => updateAppt(a.id, 'rejected')}>Reject</Button>
                        </>
                      )}
                      {a.status === 'confirmed' && (
                        <>
                          <Button variant="outline" size="sm" onClick={() => setConsultModal(a)}>Add consultation</Button>
                          <Button variant="outline" size="sm" onClick={() => updateAppt(a.id, 'completed')}>Complete</Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>

        <Modal open={Boolean(consultModal)} onClose={() => setConsultModal(null)} title="Record consultation & diagnosis" maxWidth="max-w-xl">
          <form onSubmit={submitConsultation} className="space-y-3">
            <Field label="Chief complaint"><Input required value={consultForm.chiefComplaint} onChange={(e) => setConsultForm({ ...consultForm, chiefComplaint: e.target.value })} /></Field>
            <Field label="Examination notes"><Textarea rows={2} value={consultForm.examinationNotes} onChange={(e) => setConsultForm({ ...consultForm, examinationNotes: e.target.value })} /></Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Diagnosis"><Input value={consultForm.diagnosisName} onChange={(e) => setConsultForm({ ...consultForm, diagnosisName: e.target.value })} /></Field>
              <Field label="ICD code"><Input value={consultForm.icdCode} onChange={(e) => setConsultForm({ ...consultForm, icdCode: e.target.value })} /></Field>
              <Field label="Severity">
                <Select value={consultForm.severity} onChange={(e) => setConsultForm({ ...consultForm, severity: e.target.value })}>
                  <option value="mild">Mild</option>
                  <option value="moderate">Moderate</option>
                  <option value="severe">Severe</option>
                  <option value="critical">Critical</option>
                </Select>
              </Field>
            </div>
            <Field label="Treatment plan"><Textarea rows={2} value={consultForm.treatmentPlan} onChange={(e) => setConsultForm({ ...consultForm, treatmentPlan: e.target.value })} /></Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setConsultModal(null)}>Cancel</Button>
              <Button type="submit">Save consultation</Button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  if (activeTab === 'patients') {
    return (
      <div className="space-y-6">
        <Surface className="overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Authorized patients</h2>
          </div>
          {patients.length === 0 ? (
            <EmptyState title="No assigned patients" description="Only patients assigned to you through appointments or records are visible." />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Patient</th>
                  <th className="px-4 py-2.5">MRN</th>
                  <th className="px-4 py-2.5">Allergies</th>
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
                    <td className="px-4 py-3 text-slate-600">{p.allergies || 'None recorded'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>

        <Surface className="p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">Private medical documents</h2>
          <form onSubmit={handleUploadDoc} className="flex flex-wrap items-end gap-3 pb-4 border-b border-slate-200">
            <Field label="Patient">
              <Select value={uploadPatientId} onChange={(e) => setUploadPatientId(e.target.value)} className="w-56">
                <option value="">Select patient</option>
                {patients.map((p) => <option key={p.id} value={p.id}>{p.full_name} ({p.mrn})</option>)}
              </Select>
            </Field>
            <Field label="PDF / Image (max 15 MB)">
              <input type="file" accept=".pdf,image/png,image/jpeg,image/webp" onChange={(e) => setUploadFile(e.target.files?.[0] || null)} className="text-xs" />
            </Field>
            <Button type="submit" size="sm" disabled={!uploadFile || !uploadPatientId}>Upload private file</Button>
          </form>
          {documents.length === 0 ? (
            <p className="text-xs text-slate-500">No private documents uploaded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {documents.map((doc) => (
                <div key={doc.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-slate-400" />
                    <div>
                      <p className="font-medium text-slate-900">{doc.original_filename}</p>
                      <p className="text-[11px] text-slate-500">{doc.document_type} · {formatDateTime(doc.created_at)}</p>
                    </div>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => openPrivateDocument(doc.id)}>Open (120s link)</Button>
                </div>
              ))}
            </div>
          )}
        </Surface>

        <Surface className="overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Medical records</h2>
          </div>
          {records.length === 0 ? (
            <EmptyState title="No records yet" description="Completed consultations populate this patient timeline." />
          ) : (
            <div className="divide-y divide-slate-100">
              {records.map((r) => (
                <div key={r.id} className="px-4 py-3 text-xs">
                  <p className="font-medium text-slate-900">{r.title}</p>
                  <p className="text-slate-600 mt-0.5">{r.summary}</p>
                  <p className="text-[11px] text-slate-400 mt-1">{r.patient_profiles?.full_name} · {formatDateTime(r.recorded_at)}</p>
                </div>
              ))}
            </div>
          )}
        </Surface>
      </div>
    );
  }

  if (activeTab === 'prescriptions') {
    return (
      <div className="space-y-4">
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setRxModal(true)}>
            <Plus className="h-3.5 w-3.5" /> New prescription
          </Button>
        </div>
        <Surface className="divide-y divide-slate-100">
          {prescriptions.length === 0 ? (
            <EmptyState title="No prescriptions issued" description="Create prescriptions directly for your authorized patients." />
          ) : (
            prescriptions.map((rx) => (
              <div key={rx.id} className="p-4 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <p className="font-medium text-slate-900">{rx.patient_profiles?.full_name || 'Patient'}</p>
                  <span className="font-mono text-[11px] text-slate-500">{formatDate(rx.issued_at)}</span>
                </div>
                <ul className="space-y-1 text-slate-700">
                  {(rx.prescription_items || []).map((it: any) => (
                    <li key={it.id}>
                      <span className="font-medium">{it.medicine_name}</span> — {it.dosage} · {it.frequency} · {it.duration}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </Surface>

        <Modal open={rxModal} onClose={() => setRxModal(false)} title="Issue prescription">
          <form onSubmit={submitPrescription} className="space-y-3">
            <Field label="Patient">
              <Select required value={rxForm.patientId} onChange={(e) => setRxForm({ ...rxForm, patientId: e.target.value })}>
                <option value="">Select patient</option>
                {patients.map((p) => <option key={p.id} value={p.id}>{p.full_name} ({p.mrn})</option>)}
              </Select>
            </Field>
            <Field label="Medicine name"><Input required value={rxForm.medicineName} onChange={(e) => setRxForm({ ...rxForm, medicineName: e.target.value })} /></Field>
            <div className="grid grid-cols-3 gap-2">
              <Field label="Dosage"><Input required placeholder="500 mg" value={rxForm.dosage} onChange={(e) => setRxForm({ ...rxForm, dosage: e.target.value })} /></Field>
              <Field label="Frequency"><Input required placeholder="Twice daily" value={rxForm.frequency} onChange={(e) => setRxForm({ ...rxForm, frequency: e.target.value })} /></Field>
              <Field label="Duration"><Input required placeholder="7 days" value={rxForm.duration} onChange={(e) => setRxForm({ ...rxForm, duration: e.target.value })} /></Field>
            </div>
            <Field label="Additional notes"><Textarea rows={2} value={rxForm.notes} onChange={(e) => setRxForm({ ...rxForm, notes: e.target.value })} /></Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setRxModal(false)}>Cancel</Button>
              <Button type="submit">Issue prescription</Button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  if (activeTab === 'consented') {
    return (
      <Surface className="divide-y divide-slate-100">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Cross-hospital consented records</h2>
          <p className="text-[11px] text-slate-500">Every view is logged automatically and expires when the patient revokes consent.</p>
        </div>
        {consented.consents.length === 0 ? (
          <EmptyState
            title="No active cross-hospital consent grants"
            description="When a patient explicitly grants your hospital temporary read access from another clinic, authorized records appear here."
          />
        ) : (
          consented.records.map((r) => (
            <div key={r.id} className="px-4 py-3 text-xs">
              <p className="font-medium text-slate-900">{r.title}</p>
              <p className="text-slate-600 mt-0.5">{r.summary}</p>
              <p className="text-[11px] text-slate-400 mt-1">Shared from {r.hospitals?.name} · {formatDate(r.recorded_at)}</p>
            </div>
          ))
        )}
      </Surface>
    );
  }

  return (
    <div className="grid lg:grid-cols-2 gap-6 items-start">
      <Surface className="p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Professional profile</h2>
        {myDoctor ? (
          <form onSubmit={handleSaveProfile} className="space-y-3">
            <Field label="Full name"><Input value={myDoctor.full_name} onChange={(e) => setMyDoctor({ ...myDoctor, full_name: e.target.value })} /></Field>
            <Field label="Qualifications"><Input value={myDoctor.qualifications} onChange={(e) => setMyDoctor({ ...myDoctor, qualifications: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Specialization"><Input value={myDoctor.specialization} onChange={(e) => setMyDoctor({ ...myDoctor, specialization: e.target.value })} /></Field>
              <Field label="Years experience"><Input type="number" min={0} value={myDoctor.years_experience} onChange={(e) => setMyDoctor({ ...myDoctor, years_experience: e.target.value })} /></Field>
            </div>
            <Field label="Biography"><Textarea rows={3} value={myDoctor.biography} onChange={(e) => setMyDoctor({ ...myDoctor, biography: e.target.value })} /></Field>
            <Button type="submit">Save profile</Button>
          </form>
        ) : (
          <p className="text-xs text-slate-500">Loading doctor profile...</p>
        )}
      </Surface>

      <Surface className="p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Consultation timings</h2>
        <form onSubmit={handleAddSlot} className="grid grid-cols-2 gap-3">
          <Field label="Day of week">
            <Select value={slotForm.dayOfWeek} onChange={(e) => setSlotForm({ ...slotForm, dayOfWeek: Number(e.target.value) })}>
              {DAYS_OF_WEEK.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </Select>
          </Field>
          <Field label="Slot length (mins)">
            <Input type="number" min={10} max={120} value={slotForm.slotMinutes} onChange={(e) => setSlotForm({ ...slotForm, slotMinutes: Number(e.target.value) })} />
          </Field>
          <Field label="Start time"><Input type="time" value={slotForm.startTime} onChange={(e) => setSlotForm({ ...slotForm, startTime: e.target.value })} /></Field>
          <Field label="End time"><Input type="time" value={slotForm.endTime} onChange={(e) => setSlotForm({ ...slotForm, endTime: e.target.value })} /></Field>
          <div className="col-span-2">
            <Button type="submit" size="sm">Add consultation window</Button>
          </div>
        </form>
        {myDoctor?.doctor_availability?.length > 0 && (
          <div className="divide-y divide-slate-100 border-t border-slate-200 pt-2">
            {myDoctor.doctor_availability.map((s: any) => (
              <div key={s.id} className="py-2 flex items-center justify-between text-xs">
                <span className="font-medium text-slate-800">{DAYS_OF_WEEK[s.day_of_week]}</span>
                <span className="font-mono text-slate-600">{String(s.start_time).slice(0, 5)} – {String(s.end_time).slice(0, 5)} · {s.slot_minutes}m slots</span>
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}
