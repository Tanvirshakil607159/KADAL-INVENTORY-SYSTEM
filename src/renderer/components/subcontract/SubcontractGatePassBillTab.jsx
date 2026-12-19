import React, { useState, useEffect, useCallback, useMemo } from 'react';
import useStore from '../../store/useStore';
import ProformaInvoicePrintView from '../finance/ProformaInvoicePrintView';
import {
  Truck, Box, Package, Trash2, Printer, RefreshCw, Landmark, Eye,
  Download, CheckCircle, AlertCircle, Lock, ShieldCheck
} from 'lucide-react';

export default function SubcontractGatePassBillTab({ mode = 'gate-pass', onDataChanged }) {
  const { addToast, showConfirm, user } = useStore();
  const isAdmin = ['Admin', 'Super Admin'].includes(user?.roleName || user?.role_name);

  // Gate Pass State
  const [gpSubTab, setGpSubTab] = useState('create'); // 'create' | 'history'
  const [availableChallans, setAvailableChallans] = useState([]);
  const [selectedChallans, setSelectedChallans] = useState([]);
  const [gpHistory, setGpHistory] = useState([]);
  const [nextGpNo, setNextGpNo] = useState('SC-GP-...');
  const [polyBags, setPolyBags] = useState(0);
  const [cartons, setCartons] = useState(0);
  const [plasticBags, setPlasticBags] = useState(0);
  const [creatingGp, setCreatingGp] = useState(false);

  // Bill & Reconciliation State
  const [billSubTab, setBillSubTab] = useState('reconcile'); // 'reconcile' | 'bills'
  const [pis, setPis] = useState([]);
  const [reconModalPi, setReconModalPi] = useState(null);
  const [reconData, setReconData] = useState(null);
  const [loadingRecon, setLoadingRecon] = useState(false);
  const [transferTarget, setTransferTarget] = useState(null);
  const [customBillNo, setCustomBillNo] = useState('');
  const [customBillDate, setCustomBillDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [transferring, setTransferring] = useState(false);
  const [previewBill, setPreviewBill] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [chRes, gpRes, nextGpRes, piRes] = await Promise.all([
        window.kadal.challans.getAll({ subcontract: true, status: 'ACTIVE', excludeUsedInGatePass: true }).catch(() => ({ success: false })),
        window.kadal.gatePass.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.gatePass.getNextNumber({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.finance.getAll({ subcontract: true }).catch(() => ({ success: false })),
      ]);
      if (chRes?.success) setAvailableChallans(chRes.data || []);
      if (gpRes?.success) setGpHistory(gpRes.data || []);
      if (nextGpRes?.success && nextGpRes.data) setNextGpNo(nextGpRes.data);
      if (piRes?.success) setPis(piRes.data || []);
    } catch (e) {
      addToast('error', 'Failed to load Subcontract Gate Pass / Bill data');
    }
    setLoading(false);
  }, [addToast]);

  useEffect(() => { loadData(); }, [loadData]);

  // ==================== GATE PASS HANDLERS ====================
  const handleCreateGatePass = async () => {
    if (selectedChallans.length === 0) {
      addToast('error', 'Select at least one Subcontract Challan');
      return;
    }
    setCreatingGp(true);
    try {
      const uniqueReceivers = [...new Set(selectedChallans.map(c => c.receiver_name).filter(Boolean))];
      const res = await window.kadal.gatePass.create({
        isSubcontract: true,
        challanIds: selectedChallans.map(c => c.id),
        receiverName: uniqueReceivers.join(', '),
        challans: selectedChallans,
        polyBags: parseInt(polyBags, 10) || 0,
        cartons: parseInt(cartons, 10) || 0,
        plasticBags: parseInt(plasticBags, 10) || 0,
      });
      const out = res?.data || res;
      if (res?.success && (out?.success || out?.id || out?.pendingApproval)) {
        if (out.pendingApproval) {
          addToast('info', 'Subcontract Gate Pass sent for Admin approval');
        } else {
          addToast('success', `Subcontract Gate Pass ${out.gatePassNumber} created!`);
          try { await window.kadal.gatePass.exportPdf(out.id); } catch (e) {}
        }
        setSelectedChallans([]);
        setPolyBags(0);
        setCartons(0);
        setPlasticBags(0);
        setGpSubTab('history');
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', out?.error || res?.error || 'Failed to create Gate Pass');
      }
    } catch (err) {
      addToast('error', err.message || 'Error creating Subcontract Gate Pass');
    }
    setCreatingGp(false);
  };

  // ==================== BILL & RECONCILIATION HANDLERS ====================
  const openReconciliation = async (pi) => {
    setReconModalPi(pi);
    setLoadingRecon(true);
    try {
      const res = await window.kadal.finance.getPiReconciliation(pi.id);
      setReconData(res?.success ? res.data : res);
    } catch (e) {
      addToast('error', e.message || 'Failed to load PI reconciliation');
    }
    setLoadingRecon(false);
  };

  const openTransferModal = async (pi) => {
    if (!pi.is_100_percent_received) {
      addToast('warning', 'Commercial Bill is locked until 100% of items are confirmed received from the Recipient side.');
      return;
    }
    setTransferTarget(pi);
    setCustomBillDate(new Date().toISOString().split('T')[0]);
    try {
      const res = await window.kadal.finance.getNextBillNumber(pi.applicant_name, { subcontract: true });
      const bNo = res?.success ? res.data : (typeof res === 'string' ? res : '');
      setCustomBillNo(bNo || '');
    } catch (e) {
      setCustomBillNo('');
    }
  };

  const handleConfirmTransferBill = async () => {
    if (!transferTarget) return;
    if (!customBillNo.trim()) { addToast('error', 'Enter a Commercial Bill Number'); return; }
    setTransferring(true);
    try {
      const res = await window.kadal.finance.transferToBill(
        transferTarget.id,
        customBillNo.trim(),
        customBillDate
      );
      const out = res?.data || res;
      if (res?.success || out?.billNumber) {
        addToast('success', `Subcontract Commercial Bill #${out?.billNumber || customBillNo.trim()} generated!`);
        setTransferTarget(null);
        setReconModalPi(null);
        setBillSubTab('bills');
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || 'Failed to transfer PI to Commercial Bill');
      }
    } catch (err) {
      addToast('error', err.message || 'Error generating Commercial Bill');
    }
    setTransferring(false);
  };

  const commercialBills = useMemo(() => pis.filter(p => p.status === 'BILLED' || Boolean(p.bill_number)), [pis]);

  // ==================== RENDER: GATE PASS MODE ====================
  if (mode === 'gate-pass') {
    const unselectedChallans = availableChallans.filter(c => !selectedChallans.some(sc => sc.id === c.id));
    return (
      <div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="toolbar-left" style={{ display: 'flex', gap: 8 }}>
            <button className={`btn btn-sm ${gpSubTab === 'create' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setGpSubTab('create')}>
              <Truck size={14} /> Create Subcontract Gate Pass
            </button>
            <button className={`btn btn-sm ${gpSubTab === 'history' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setGpSubTab('history')}>
              Gate Pass History ({gpHistory.length})
            </button>
          </div>
          <div className="toolbar-right">
            <button className="btn btn-outline btn-sm" onClick={loadData}><RefreshCw size={14} /></button>
          </div>
        </div>

        {gpSubTab === 'create' ? (
          <div className="grid-2">
            <div className="card">
              <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 className="card-title">Available Subcontract Challans</h3>
                <span className="badge badge-info text-mono">{nextGpNo}</span>
              </div>
              {unselectedChallans.length === 0 ? (
                <div className="text-muted text-center" style={{ padding: 28 }}>
                  No active unassigned Subcontract Challans available.
                </div>
              ) : (
                <div className="table-wrapper">
                  <table className="data-table">
                    <thead>
                      <tr><th>Challan No</th><th>Client</th><th>Truck No</th><th className="text-right">Qty</th><th></th></tr>
                    </thead>
                    <tbody>
                      {unselectedChallans.map(c => (
                        <tr key={c.id}>
                          <td className="text-mono fw-bold">{c.challan_number}</td>
                          <td>{c.receiver_name}</td>
                          <td className="text-mono" style={{ fontSize: 12 }}>{c.truck_number || '-'}</td>
                          <td className="text-right text-mono">{c.total_quantity || 0}</td>
                          <td className="text-right">
                            <button className="btn btn-primary btn-xs" onClick={() => setSelectedChallans(prev => [...prev, c])}>
                              Add +
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="card">
              <div className="card-header">
                <h3 className="card-title">Selected Challans & Packaging Details</h3>
              </div>
              <div className="table-wrapper" style={{ marginBottom: 16 }}>
                <table className="data-table">
                  <thead><tr><th>Challan No</th><th>Receiver</th><th>Truck</th><th></th></tr></thead>
                  <tbody>
                    {selectedChallans.length === 0 ? (
                      <tr><td colSpan={4} className="text-center text-muted" style={{ padding: 18 }}>Click "Add +" on the left to include Subcontract Challans.</td></tr>
                    ) : selectedChallans.map(c => (
                      <tr key={c.id}>
                        <td className="text-mono fw-bold">{c.challan_number}</td>
                        <td>{c.receiver_name}</td>
                        <td className="text-mono">{c.truck_number || '-'}</td>
                        <td className="text-right">
                          <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setSelectedChallans(prev => prev.filter(x => x.id !== c.id))}>
                            <Trash2 size={14} color="var(--danger)" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label className="form-label"><Box size={13} /> Poly Bags</label>
                  <input type="number" min="0" className="form-input" value={polyBags} onChange={e => setPolyBags(e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label"><Package size={13} /> Carton Boxes</label>
                  <input type="number" min="0" className="form-input" value={cartons} onChange={e => setCartons(e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label"><Box size={13} /> Plastic Bags</label>
                  <input type="number" min="0" className="form-input" value={plasticBags} onChange={e => setPlasticBags(e.target.value)} />
                </div>
              </div>

              <button
                className="btn btn-primary"
                style={{ width: '100%', marginTop: 10 }}
                onClick={handleCreateGatePass}
                disabled={creatingGp || selectedChallans.length === 0}
              >
                <Truck size={16} /> {creatingGp ? 'Creating...' : 'Create & Export Subcontract Gate Pass'}
              </button>
            </div>
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Gate Pass No</th>
                  <th>Date</th>
                  <th className="text-right">Poly Bags</th>
                  <th className="text-right">Cartons</th>
                  <th className="text-right">Plastic Bags</th>
                  <th>Created By</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {gpHistory.length === 0 ? (
                  <tr><td colSpan={7} className="text-center text-muted" style={{ padding: 28 }}>No Subcontract Gate Passes created yet.</td></tr>
                ) : gpHistory.map(gp => (
                  <tr key={gp.id}>
                    <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{gp.gate_pass_number}</td>
                    <td style={{ fontSize: 12 }}>{gp.created_at ? new Date(gp.created_at).toLocaleString('en-GB') : '-'}</td>
                    <td className="text-right text-mono">{gp.poly_bags || 0}</td>
                    <td className="text-right text-mono">{gp.cartons || 0}</td>
                    <td className="text-right text-mono">{gp.plastic_bags || 0}</td>
                    <td>{gp.created_by_name || '-'}</td>
                    <td className="text-right">
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button
                          className="btn btn-outline btn-xs"
                          onClick={async () => {
                            try { await window.kadal.gatePass.exportPdf(gp.id); } catch (e) { addToast('error', e.message); }
                          }}
                        >
                          <Printer size={12} /> PDF
                        </button>
                        {isAdmin && (
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            onClick={async () => {
                              const ok = await showConfirm({ title: 'Delete Gate Pass', message: `Delete ${gp.gate_pass_number}?`, type: 'danger', confirmText: 'Delete' });
                              if (!ok) return;
                              const r = await window.kadal.gatePass.delete(gp.id);
                              if (r?.success) { addToast('success', 'Gate Pass deleted'); loadData(); }
                            }}
                          >
                            <Trash2 size={14} color="var(--danger)" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  // ==================== RENDER: COMMERCIAL BILL MODE ====================
  if (previewBill) {
    return (
      <ProformaInvoicePrintView
        pi={previewBill}
        mode="bill"
        onBack={() => setPreviewBill(null)}
        onExportPdf={async (customData) => {
          try {
            await window.kadal.finance.exportPdf({ ...previewBill, ...(customData || {}), isBill: true });
            addToast('success', 'Commercial Bill PDF exported');
          } catch (e) {
            addToast('error', e.message || 'Use Print in browser version');
          }
        }}
      />
    );
  }

  return (
    <div>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="toolbar-left" style={{ display: 'flex', gap: 8 }}>
          <button className={`btn btn-sm ${billSubTab === 'reconcile' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setBillSubTab('reconcile')}>
            <ShieldCheck size={14} /> PI Reconciliation & Bill Eligibility ({pis.length})
          </button>
          <button className={`btn btn-sm ${billSubTab === 'bills' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setBillSubTab('bills')}>
            <Landmark size={14} /> Finalized Commercial Bills ({commercialBills.length})
          </button>
        </div>
        <div className="toolbar-right">
          <button className="btn btn-outline btn-sm" onClick={loadData}><RefreshCw size={14} /></button>
        </div>
      </div>

      {billSubTab === 'reconcile' ? (
        <>
          <div style={{ padding: '10px 14px', background: 'rgba(16,185,129,0.08)', border: '1px solid var(--border)', borderRadius: 8, marginBottom: 14, fontSize: 12 }}>
            <strong>Commercial Billing Condition:</strong> A Subcontract Proforma Invoice can only be converted into a <strong>Commercial Bill</strong> once <strong>100% of its order quantities are confirmed received from the Recipient side</strong>.
          </div>

          {loading ? (
            <div className="loading"><div className="spinner"></div></div>
          ) : pis.length === 0 ? (
            <div className="empty-state">
              <Landmark size={46} strokeWidth={1.2} />
              <h3>No Subcontract PIs to Reconcile</h3>
              <p>Create a Subcontract PI, deliver items via Challan, and confirm full Recipient Receipt to generate a Commercial Bill.</p>
            </div>
          ) : (
            <div className="table-wrapper">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>PI Number</th>
                    <th>Client / Applicant</th>
                    <th className="text-right">PI Ordered</th>
                    <th className="text-right">Dispatched</th>
                    <th className="text-right">Recipient Received</th>
                    <th>Fulfillment</th>
                    <th className="text-right">Amount</th>
                    <th>Bill Status / Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pis.map(pi => {
                    const pct = Number(pi.fulfillment_pct || 0);
                    const isBilled = pi.status === 'BILLED' || Boolean(pi.bill_number);
                    const ready = Boolean(pi.is_100_percent_received) && !isBilled;
                    return (
                      <tr key={pi.id}>
                        <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{pi.pi_number}</td>
                        <td style={{ fontWeight: 600 }}>{pi.applicant_name}</td>
                        <td className="text-right text-mono">{Number(pi.total_quantity || 0).toLocaleString()}</td>
                        <td className="text-right text-mono">{Number(pi.dispatched_quantity || 0).toLocaleString()}</td>
                        <td className="text-right text-mono fw-bold" style={{ color: pct >= 100 ? 'var(--success)' : 'var(--warning)' }}>
                          {Number(pi.received_quantity || 0).toLocaleString()}
                        </td>
                        <td style={{ minWidth: 140 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
                            <span>{pct >= 100 ? 'Full Receive' : 'Pending Receive'}</span>
                            <strong>{pct}%</strong>
                          </div>
                          <div style={{ height: 6, background: 'var(--bg-tertiary)', borderRadius: 4, overflow: 'hidden' }}>
                            <div style={{ width: `${pct}%`, height: '100%', background: pct >= 100 ? 'var(--success)' : 'var(--warning)' }} />
                          </div>
                        </td>
                        <td className="text-right text-mono fw-bold">
                          {pi.currency_symbol || '$'}{Number(pi.total_amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <button className="btn btn-outline btn-xs" onClick={() => openReconciliation(pi)}>
                              <Eye size={12} /> Reconcile
                            </button>
                            {isBilled ? (
                              <span className="badge badge-success text-mono">Billed: {pi.bill_number}</span>
                            ) : ready ? (
                              <button className="btn btn-primary btn-xs" onClick={() => openTransferModal(pi)}>
                                <CheckCircle size={12} /> Generate Commercial Bill
                              </button>
                            ) : (
                              <span className="badge badge-warning" title="100% recipient receive required before billing">
                                <Lock size={11} style={{ marginRight: 4 }} /> Locked ({pct}% Received)
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Bill Number</th>
                <th>Bill Date</th>
                <th>Ref PI Number</th>
                <th>Client / Applicant</th>
                <th>Challans</th>
                <th className="text-right">Total Qty</th>
                <th className="text-right">Total Amount</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {commercialBills.length === 0 ? (
                <tr><td colSpan={8} className="text-center text-muted" style={{ padding: 28 }}>No Subcontract Commercial Bills finalized yet.</td></tr>
              ) : commercialBills.map(b => (
                <tr key={b.id}>
                  <td className="text-mono fw-bold" style={{ color: 'var(--success)' }}>{b.bill_number}</td>
                  <td style={{ fontSize: 12 }}>{b.bill_date ? new Date(b.bill_date).toLocaleDateString('en-GB') : '-'}</td>
                  <td className="text-mono" style={{ fontSize: 12 }}>{b.pi_number}</td>
                  <td style={{ fontWeight: 600 }}>{b.applicant_name}</td>
                  <td className="text-mono" style={{ fontSize: 11 }}>{b.challan_numbers || '-'}</td>
                  <td className="text-right text-mono">{Number(b.total_quantity || 0).toLocaleString()}</td>
                  <td className="text-right text-mono fw-bold">
                    {b.currency_symbol || '$'}{Number(b.total_amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </td>
                  <td className="text-right">
                    <div style={{ display: 'inline-flex', gap: 4 }}>
                      <button className="btn btn-outline btn-xs" onClick={() => setPreviewBill(b)}>
                        <Eye size={12} /> View / Print Bill
                      </button>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="Export Bill PDF"
                        onClick={async () => {
                          try { await window.kadal.finance.exportPdf({ ...b, isBill: true }); } catch (e) { addToast('error', e.message); }
                        }}
                      >
                        <Download size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Reconciliation Breakdown Modal */}
      {reconModalPi && (
        <div className="modal-overlay" onClick={() => setReconModalPi(null)}>
          <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Subcontract PI Reconciliation — {reconModalPi.pi_number}</h3>
              <button className="btn-control btn-close" onClick={() => setReconModalPi(null)}>✕</button>
            </div>
            <div className="modal-body">
              {loadingRecon || !reconData ? (
                <div className="loading"><div className="spinner"></div></div>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, marginBottom: 16 }}>
                    <div style={{ padding: 12, background: 'var(--bg-tertiary)', borderRadius: 8 }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>Ordered Qty</div>
                      <div className="text-mono fw-bold" style={{ fontSize: 18 }}>{reconData.totalOrdered}</div>
                    </div>
                    <div style={{ padding: 12, background: 'var(--bg-tertiary)', borderRadius: 8 }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>Dispatched Qty</div>
                      <div className="text-mono fw-bold" style={{ fontSize: 18 }}>{reconData.totalDispatched}</div>
                    </div>
                    <div style={{ padding: 12, background: 'var(--bg-tertiary)', borderRadius: 8 }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>Recipient Received</div>
                      <div className="text-mono fw-bold" style={{ fontSize: 18, color: reconData.is100PercentReceived ? 'var(--success)' : 'var(--warning)' }}>
                        {reconData.totalReceived}
                      </div>
                    </div>
                    <div style={{ padding: 12, background: 'var(--bg-tertiary)', borderRadius: 8 }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>Fulfillment</div>
                      <div className="text-mono fw-bold" style={{ fontSize: 18 }}>{reconData.overallFulfillmentPct}%</div>
                    </div>
                  </div>

                  <h4 style={{ fontSize: 13, marginBottom: 8 }}>Item-by-Item Recipient Receipt Breakdown</h4>
                  <div className="table-wrapper" style={{ marginBottom: 14 }}>
                    <table className="data-table">
                      <thead>
                        <tr><th>Item</th><th className="text-right">PI Ordered</th><th className="text-right">Dispatched</th><th className="text-right">Received</th><th className="text-right">Remaining</th><th>Status</th></tr>
                      </thead>
                      <tbody>
                        {(reconData.items || []).map((it, idx) => (
                          <tr key={it.id || idx}>
                            <td style={{ fontWeight: 600 }}>{it.item_description || it.itemDescription}</td>
                            <td className="text-right text-mono">{it.orderQuantity}</td>
                            <td className="text-right text-mono">{it.dispatchedQuantity}</td>
                            <td className="text-right text-mono fw-bold">{it.receivedQuantity}</td>
                            <td className="text-right text-mono">{it.remainingToReceive}</td>
                            <td>
                              <span className={`badge ${it.isFullyReceived ? 'badge-success' : 'badge-warning'}`}>
                                {it.isFullyReceived ? '100% Received' : `${it.fulfillmentPct}%`}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setReconModalPi(null)}>Close</button>
              {reconData?.canTransferToBill && (
                <button className="btn btn-primary" onClick={() => openTransferModal(reconModalPi)}>
                  <CheckCircle size={14} /> Transfer to Commercial Bill
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Transfer to Commercial Bill Modal */}
      {transferTarget && (
        <div className="modal-overlay" onClick={() => setTransferTarget(null)}>
          <div className="modal" style={{ maxWidth: 460 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Generate Subcontract Commercial Bill</h3>
              <button className="btn-control btn-close" onClick={() => setTransferTarget(null)}>✕</button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, background: 'rgba(16,185,129,0.1)', borderRadius: 8, marginBottom: 14, fontSize: 12 }}>
                <strong>100% Recipient Receipt Verified</strong> for PI <strong>{transferTarget.pi_number}</strong> ({transferTarget.applicant_name}).
              </div>
              <div className="form-group">
                <label className="form-label">Commercial Bill Number *</label>
                <input className="form-input text-mono" value={customBillNo} onChange={e => setCustomBillNo(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="form-label">Bill Date *</label>
                <input type="date" className="form-input" value={customBillDate} onChange={e => setCustomBillDate(e.target.value)} />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setTransferTarget(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleConfirmTransferBill} disabled={transferring}>
                {transferring ? 'Generating Bill...' : 'Confirm & Create Commercial Bill'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
