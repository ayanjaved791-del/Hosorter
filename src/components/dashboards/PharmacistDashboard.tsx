import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { Plus, Pill } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { formatCurrency, formatDateTime, formatLabel } from '../../lib/utils';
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
  Textarea,
} from '../ui/Primitives';

export function PharmacistDashboard({
  hospitalId,
  activeTab,
  onToast,
}: {
  hospitalId: string;
  activeTab: string;
  onToast: (type: 'success' | 'error', message: string) => void;
}) {
  const [medicines, setMedicines] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [prescriptions, setPrescriptions] = useState<any[]>([]);

  const [addModal, setAddModal] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<any>(null);
  const [medImage, setMedImage] = useState<File | null>(null);

  const [medForm, setMedForm] = useState({
    name: '',
    description: '',
    manufacturer: '',
    batchNumber: '',
    unitPriceDollars: '0.00',
    stockQuantity: 0,
    lowStockThreshold: 15,
    expiryDate: '',
  });
  const [adjForm, setAdjForm] = useState({
    transactionType: 'restock',
    quantity: 1,
    notes: '',
  });

  async function loadData() {
    try {
      if (activeTab === 'overview' || activeTab === 'catalogue') {
        const res = await apiRequest('/api/hospital/medicines', { hospitalId });
        setMedicines(res.medicines || []);
      } else if (activeTab === 'ledger') {
        const res = await apiRequest('/api/hospital/inventory-transactions', { hospitalId });
        setTransactions(res.transactions || []);
      } else if (activeTab === 'prescriptions') {
        const res = await apiRequest('/api/hospital/prescriptions', { hospitalId });
        setPrescriptions(res.prescriptions || []);
      }
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  useEffect(() => {
    loadData();
  }, [hospitalId, activeTab]);

  async function handleAddMedicine(e: React.FormEvent) {
    e.preventDefault();
    try {
      let imageUrl: string | null = null;
      let imageStorageKey: string | null = null;

      if (medImage) {
        const fd = new FormData();
        fd.append('file', medImage);
        fd.append('category', 'medicines');
        const up = await apiRequest('/api/files/upload-public', {
          method: 'POST',
          hospitalId,
          body: fd,
          isFormData: true,
        });
        imageUrl = up.publicUrl;
        imageStorageKey = up.storageKey;
      }

      const unitPriceCents = Math.round(Number(medForm.unitPriceDollars || 0) * 100);
      await apiRequest('/api/hospital/medicines', {
        method: 'POST',
        hospitalId,
        body: {
          name: medForm.name,
          description: medForm.description,
          manufacturer: medForm.manufacturer,
          batchNumber: medForm.batchNumber,
          unitPriceCents,
          stockQuantity: Number(medForm.stockQuantity),
          lowStockThreshold: Number(medForm.lowStockThreshold),
          expiryDate: medForm.expiryDate,
          imageUrl,
          imageStorageKey,
        },
      });
      setAddModal(false);
      setMedImage(null);
      setMedForm({ name: '', description: '', manufacturer: '', batchNumber: '', unitPriceDollars: '0.00', stockQuantity: 0, lowStockThreshold: 15, expiryDate: '' });
      onToast('success', 'Medicine added to catalogue.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  async function handleAdjustStock(e: React.FormEvent) {
    e.preventDefault();
    if (!adjustTarget) return;
    const rawQty = Math.max(1, Math.abs(Number(adjForm.quantity)));
    const delta = adjForm.transactionType === 'restock' ? rawQty : -rawQty;
    try {
      await apiRequest(`/api/hospital/medicines/${adjustTarget.id}/adjust`, {
        method: 'POST',
        hospitalId,
        body: {
          quantityDelta: delta,
          transactionType: adjForm.transactionType,
          notes: adjForm.notes,
        },
      });
      setAdjustTarget(null);
      setAdjForm({ transactionType: 'restock', quantity: 1, notes: '' });
      onToast('success', 'Stock updated and recorded in inventory ledger.');
      loadData();
    } catch (err) {
      onToast('error', (err as ApiError).message);
    }
  }

  const available = medicines.filter((m) => m.computed_status === 'available').length;
  const lowStock = medicines.filter((m) => m.computed_status === 'low_stock').length;
  const outOfStock = medicines.filter((m) => m.computed_status === 'out_of_stock').length;
  const expired = medicines.filter((m) => m.computed_status === 'expired').length;

  if (activeTab === 'overview') {
    const chartData = [
      { status: 'Available', count: available },
      { status: 'Low Stock', count: lowStock },
      { status: 'Out of Stock', count: outOfStock },
      { status: 'Expired', count: expired },
    ];
    return (
      <div className="space-y-6">
        <Surface>
          <div className="grid grid-cols-2 lg:grid-cols-4">
            <StatCell label="Total SKUs" value={medicines.length} />
            <StatCell label="Available" value={available} />
            <StatCell label="Low / out of stock" value={lowStock + outOfStock} />
            <StatCell label="Expired" value={expired} />
          </div>
        </Surface>
        <Surface className="p-5">
          <h2 className="text-sm font-semibold text-slate-900">Inventory status breakdown</h2>
          <p className="text-xs text-slate-500 mb-4">Calculated automatically from quantity, threshold, and expiry date.</p>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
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

  if (activeTab === 'catalogue') {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-600">Catalogue visibility only — patients cannot place online medicine orders.</p>
          <Button size="sm" onClick={() => setAddModal(true)}>
            <Plus className="h-3.5 w-3.5" /> Add medicine
          </Button>
        </div>

        <Surface className="overflow-x-auto">
          {medicines.length === 0 ? (
            <EmptyState
              title="Pharmacy catalogue is empty"
              description="Add medicines with manufacturer, expiry date, pricing, and low-stock alert thresholds."
              action={<Button size="sm" onClick={() => setAddModal(true)}>Add first medicine</Button>}
            />
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Medicine</th>
                  <th className="px-4 py-2.5">Stock</th>
                  <th className="px-4 py-2.5">Price</th>
                  <th className="px-4 py-2.5">Expiry</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {medicines.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-3 flex items-center gap-3">
                      {m.image_url ? (
                        <img src={m.image_url} alt={m.name} referrerPolicy="no-referrer" className="h-9 w-9 rounded border border-slate-200 object-cover shrink-0" />
                      ) : (
                        <div className="h-9 w-9 rounded border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0">
                          <Pill className="h-4 w-4 text-slate-400" />
                        </div>
                      )}
                      <div>
                        <p className="font-medium text-slate-900">{m.name}</p>
                        <p className="text-[11px] text-slate-500">{m.manufacturer || '—'} · Batch {m.batch_number || '—'}</p>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-800">{m.stock_quantity} <span className="text-slate-400">/ min {m.low_stock_threshold}</span></td>
                    <td className="px-4 py-3 font-mono tabular-nums">{formatCurrency(m.unit_price_cents)}</td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-600">{m.expiry_date}</td>
                    <td className="px-4 py-3"><StatusText status={m.computed_status} /></td>
                    <td className="px-4 py-3 text-right">
                      <Button variant="outline" size="sm" onClick={() => setAdjustTarget(m)}>Adjust stock</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Surface>

        <Modal open={addModal} onClose={() => setAddModal(false)} title="Add medicine">
          <form onSubmit={handleAddMedicine} className="space-y-3">
            <Field label="Medicine name"><Input required value={medForm.name} onChange={(e) => setMedForm({ ...medForm, name: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Manufacturer"><Input value={medForm.manufacturer} onChange={(e) => setMedForm({ ...medForm, manufacturer: e.target.value })} /></Field>
              <Field label="Batch number"><Input value={medForm.batchNumber} onChange={(e) => setMedForm({ ...medForm, batchNumber: e.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Unit price ($)"><Input required type="number" step="0.01" min="0" value={medForm.unitPriceDollars} onChange={(e) => setMedForm({ ...medForm, unitPriceDollars: e.target.value })} /></Field>
              <Field label="Initial stock"><Input required type="number" min="0" value={medForm.stockQuantity} onChange={(e) => setMedForm({ ...medForm, stockQuantity: Number(e.target.value) })} /></Field>
              <Field label="Low threshold"><Input required type="number" min="0" value={medForm.lowStockThreshold} onChange={(e) => setMedForm({ ...medForm, lowStockThreshold: Number(e.target.value) })} /></Field>
            </div>
            <Field label="Expiry date"><Input required type="date" value={medForm.expiryDate} onChange={(e) => setMedForm({ ...medForm, expiryDate: e.target.value })} /></Field>
            <Field label="Description"><Textarea rows={2} value={medForm.description} onChange={(e) => setMedForm({ ...medForm, description: e.target.value })} /></Field>
            <Field label="Medicine photo (optional, PNG/JPEG/WebP)">
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setMedImage(e.target.files?.[0] || null)} className="text-xs" />
            </Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setAddModal(false)}>Cancel</Button>
              <Button type="submit">Add medicine</Button>
            </div>
          </form>
        </Modal>

        <Modal open={Boolean(adjustTarget)} onClose={() => setAdjustTarget(null)} title={`Adjust stock — ${adjustTarget?.name || ''}`}>
          <form onSubmit={handleAdjustStock} className="space-y-3">
            <Field label="Movement type">
              <Select value={adjForm.transactionType} onChange={(e) => setAdjForm({ ...adjForm, transactionType: e.target.value })}>
                <option value="restock">Restock (+)</option>
                <option value="dispense">Dispense (-)</option>
                <option value="adjustment">Adjustment (-)</option>
                <option value="expired_writeoff">Expired write-off (-)</option>
              </Select>
            </Field>
            <Field label="Quantity"><Input required type="number" min="1" value={adjForm.quantity} onChange={(e) => setAdjForm({ ...adjForm, quantity: Number(e.target.value) })} /></Field>
            <Field label="Notes"><Input value={adjForm.notes} onChange={(e) => setAdjForm({ ...adjForm, notes: e.target.value })} /></Field>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setAdjustTarget(null)}>Cancel</Button>
              <Button type="submit">Record adjustment</Button>
            </div>
          </form>
        </Modal>
      </div>
    );
  }

  if (activeTab === 'ledger') {
    return (
      <Surface className="overflow-x-auto">
        {transactions.length === 0 ? (
          <EmptyState title="No stock movements yet" description="Every restock, dispense, and expiry write-off is permanently recorded here." />
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Time</th>
                <th className="px-4 py-2.5">Medicine</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Delta</th>
                <th className="px-4 py-2.5">After</th>
                <th className="px-4 py-2.5">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transactions.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">{formatDateTime(t.created_at)}</td>
                  <td className="px-4 py-2.5 font-medium text-slate-900">{t.medicines?.name || '—'}</td>
                  <td className="px-4 py-2.5">{formatLabel(t.transaction_type)}</td>
                  <td className="px-4 py-2.5 font-mono tabular-nums">{t.quantity_delta > 0 ? `+${t.quantity_delta}` : t.quantity_delta}</td>
                  <td className="px-4 py-2.5 font-mono tabular-nums">{t.quantity_after}</td>
                  <td className="px-4 py-2.5 text-slate-600">{t.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Surface>
    );
  }

  return (
    <Surface className="divide-y divide-slate-100">
      <div className="px-4 py-3 border-b border-slate-200">
        <h2 className="text-sm font-semibold text-slate-900">Prescription verification (read-only)</h2>
        <p className="text-[11px] text-slate-500">Pharmacists cannot edit or delete medical records or prescriptions.</p>
      </div>
      {prescriptions.length === 0 ? (
        <EmptyState title="No prescriptions issued yet" description="Doctor-issued prescriptions for this hospital appear here for verification." />
      ) : (
        prescriptions.map((rx) => (
          <div key={rx.id} className="p-4 text-xs space-y-1.5">
            <p className="font-medium text-slate-900">{rx.patient_profiles?.full_name} · Dr. {rx.doctor_profiles?.full_name}</p>
            <ul className="text-slate-600 space-y-0.5">
              {(rx.prescription_items || []).map((it: any) => (
                <li key={it.id}>{it.medicine_name} — {it.dosage} · {it.frequency} · {it.duration}</li>
              ))}
            </ul>
          </div>
        ))
      )}
    </Surface>
  );
}
