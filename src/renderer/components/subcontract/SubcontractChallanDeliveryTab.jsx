import React, { useState, useEffect, useCallback, useMemo } from 'react';
import useStore from '../../store/useStore';
import SuggestionInput from '../ui/SuggestionInput';
import {
  ClipboardList, Plus, Trash2, Printer, FileText, FileSpreadsheet,
  RefreshCw, Layers, PackageCheck, CheckCircle, XCircle, Eye, Truck, Search
} from 'lucide-react';

export default function SubcontractChallanDeliveryTab({ mode = 'challan', onDataChanged, onJumpToStage }) {
  const { addToast, showConfirm, user } = useStore();
  const [challans, setChallans] = useState([]);
  const [pis, setPis] = useState([]);
  const [subcontractItems, setSubcontractItems] = useState([]);
  const [recipients, setRecipients] = useState([]);
  const [settings, setSettings] = useState({});
  const [nextChallanNo, setNextChallanNo] = useState('SC-...');
  const [truckSuggestions, setTruckSuggestions] = useState([]);
  const [addressSuggestions, setAddressSuggestions] = useState([]);
  const [contactSuggestions, setContactSuggestions] = useState([]);
  const [loading, setLoading] = useState(true);

  // Challan Sub-tab ('create' | 'history')
  const [challanSubTab, setChallanSubTab] = useState('create');
  const [selectedPiId, setSelectedPiId] = useState('');
  const [form, setForm] = useState({
    receiverId: '',
    receiverName: '',
    receiverContact: '',
    receiverAddress: '',
    truckNumber: '',
    notes: '',
  });
  const [truckError, setTruckError] = useState('');
  const [challanLines, setChallanLines] = useState([]);
  const [pickItemId, setPickItemId] = useState('');
  const [previewMode, setPreviewMode] = useState(false);
  const [savingChallan, setSavingChallan] = useState(false);

  // Delivery / Recipient Receipt State
  const [receiptFilter, setReceiptFilter] = useState('ALL'); // 'ALL' | 'PENDING' | 'PARTIAL' | 'RECEIVED'
  const [receivingChallan, setReceivingChallan] = useState(null);
  const [receivingRows, setReceivingRows] = useState([]);
  const [receivedByName, setReceivedByName] = useState('');
  const [receivedDate, setReceivedDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [receivedNotes, setReceivedNotes] = useState('');
  const [submittingReceipt, setSubmittingReceipt] = useState(false);
  const [viewingSlip, setViewingSlip] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [chRes, piRes, itRes, recRes, setRes, nextRes, trkRes, adrRes, cntRes] = await Promise.all([
        window.kadal.challans.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.finance.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.items.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.recipients.getAll().catch(() => ({ success: false })),
        window.kadal.settings.getAll().catch(() => ({ success: false })),
        window.kadal.challans.getNextNumber({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.challans.getFieldSuggestions('truckNumber').catch(() => ({ success: false })),
        window.kadal.challans.getFieldSuggestions('receiverAddress').catch(() => ({ success: false })),
        window.kadal.challans.getFieldSuggestions('receiverContact').catch(() => ({ success: false })),
      ]);
      if (chRes?.success) setChallans(chRes.data || []);
      if (piRes?.success) setPis((piRes.data || []).filter(p => p.status !== 'BILLED' && p.status !== 'CANCELLED'));
      if (itRes?.success) setSubcontractItems(itRes.data || []);
      if (recRes?.success) setRecipients(recRes.data || []);
      if (setRes?.success) setSettings(setRes.data || {});
      if (nextRes?.success && nextRes.data) setNextChallanNo(nextRes.data);
      if (trkRes?.success) setTruckSuggestions(trkRes.data || []);
      if (adrRes?.success) setAddressSuggestions(adrRes.data || []);
      if (cntRes?.success) setContactSuggestions(cntRes.data || []);
    } catch (e) {
      addToast('error', 'Failed to load Subcontract challans');
    }
    setLoading(false);
  }, [addToast]);

  useEffect(() => { loadData(); }, [loadData]);

  const deliverableItems = useMemo(() => {
    const prods = subcontractItems.filter(i => i.subcontract_role === 'PRODUCT');
    return prods.length > 0 ? prods : subcontractItems;
  }, [subcontractItems]);

  const selectedPi = useMemo(() => pis.find(p => Number(p.id) === Number(selectedPiId)), [pis, selectedPiId]);

  const handleSelectPi = (piIdStr) => {
    setSelectedPiId(piIdStr);
    const p = pis.find(x => String(x.id) === String(piIdStr));
    if (p) {
      setForm(prev => ({
        ...prev,
        receiverId: p.recipient_id || prev.receiverId,
        receiverName: p.applicant_name || prev.receiverName,
        receiverAddress: p.applicant_address || prev.receiverAddress,
        notes: prev.notes || `Against Subcontract PI #${p.pi_number}`,
      }));
    }
  };

  const handleImportFromPi = () => {
    if (!selectedPi || !selectedPi.items || selectedPi.items.length === 0) {
      addToast('info', 'No items found in selected Subcontract PI');
      return;
    }
    const imported = [];
    let zeroStockSkipped = 0;
    selectedPi.items.forEach(piIt => {
      const targetId = piIt.itemId || piIt.item_id;
      const matched = subcontractItems.find(i => Number(i.id) === Number(targetId)) ||
        subcontractItems.find(i => (i.name || '').trim().toLowerCase() === (piIt.itemDescription || '').trim().toLowerCase());
      if (matched) {
        const stock = Number(matched.current_stock || 0);
        if (stock <= 0) {
          zeroStockSkipped++;
          return;
        }
        imported.push({
          itemId: matched.id,
          itemName: matched.name,
          itemCode: matched.item_code,
          size: matched.size || '',
          color: matched.color || '',
          buyerName: selectedPi.buyer || matched.buyer_name || '',
          orderNumber: matched.order_number || '',
          orderQuantity: Number(piIt.quantity) || Number(matched.order_quantity) || 0,
          available: stock,
          quantity: Math.min(Number(piIt.quantity) || stock, stock),
          unit: (piIt.unit || matched.unit || 'PCS').toUpperCase(),
          piItemId: piIt.id,
        });
      }
    });

    if (imported.length === 0) {
      addToast('warning', zeroStockSkipped > 0
        ? 'Linked PI items currently have 0 produced stock. Log production in "Produced Product" first!'
        : 'Could not match PI items to produced Subcontract stock.');
      return;
    }
    setChallanLines(imported);
    addToast('success', `Loaded ${imported.length} produced Subcontract item(s) from PI #${selectedPi.pi_number}`);
  };

  const handleAddSingleItem = (idStr) => {
    setPickItemId('');
    const id = Number(idStr);
    if (!id) return;
    if (challanLines.some(l => Number(l.itemId) === id)) return;
    const it = subcontractItems.find(x => Number(x.id) === id);
    if (!it) return;
    if (!(Number(it.current_stock) > 0)) {
      addToast('warning', `"${it.name}" has 0 stock. Complete production first.`);
      return;
    }

    // Auto-detect linked Subcontract PI
    let matchedPiItem = null;
    const foundPi = pis.find(p => (p.items || []).some(piIt => Number(piIt.itemId || piIt.item_id) === id));
    if (foundPi) {
      matchedPiItem = (foundPi.items || []).find(piIt => Number(piIt.itemId || piIt.item_id) === id);
      if (!selectedPiId) {
        setSelectedPiId(String(foundPi.id));
        setForm(prev => ({
          ...prev,
          receiverId: prev.receiverId || foundPi.recipient_id || '',
          receiverName: prev.receiverName || foundPi.applicant_name || '',
          receiverAddress: prev.receiverAddress || foundPi.applicant_address || '',
          notes: prev.notes || `Against Subcontract PI #${foundPi.pi_number}`,
        }));
        addToast('info', `Auto-linked to Subcontract PI #${foundPi.pi_number}`);
      }
    }

    setChallanLines(prev => [
      ...prev,
      {
        itemId: it.id,
        itemName: it.name,
        itemCode: it.item_code,
        size: it.size || '',
        color: it.color || '',
        buyerName: it.buyer_name || '',
        orderNumber: it.order_number || '',
        orderQuantity: Number(it.order_quantity) || 0,
        available: Number(it.current_stock) || 0,
        quantity: Math.min(Number(it.order_quantity) || Number(it.current_stock) || 1, Number(it.current_stock) || 1),
        unit: (it.unit || 'PCS').toUpperCase(),
        piItemId: matchedPiItem?.id || null,
      }
    ]);
  };

  const validateChallanHeader = () => {
    if (!String(form.receiverName || '').trim()) {
      addToast('error', 'Receiver / Client name is required');
      return false;
    }
    if (!String(form.truckNumber || '').trim()) {
      setTruckError('Truck Number is required');
      addToast('error', 'Truck Number is required');
      return false;
    }
    setTruckError('');
    if (challanLines.length === 0) {
      addToast('error', 'Add at least one produced Subcontract item to deliver');
      return false;
    }
    for (const l of challanLines) {
      if (!(Number(l.quantity) > 0) || Number(l.quantity) > Number(l.available)) {
        addToast('error', `Invalid quantity for "${l.itemName}" (Available: ${l.available})`);
        return false;
      }
    }
    return true;
  };

  const handleSaveChallan = async () => {
    if (!validateChallanHeader()) return;
    setSavingChallan(true);
    try {
      const res = await window.kadal.challans.create({
        isSubcontract: true,
        receiverId: form.receiverId || null,
        receiverName: form.receiverName.trim(),
        receiverContact: form.receiverContact || '',
        receiverAddress: form.receiverAddress || '',
        truckNumber: form.truckNumber.trim(),
        notes: form.notes || '',
        piId: selectedPiId ? Number(selectedPiId) : null,
        items: challanLines.map(l => ({
          itemId: l.itemId,
          name: l.itemName,
          itemCode: l.itemCode,
          size: l.size,
          color: l.color,
          buyerName: l.buyerName,
          orderNumber: l.orderNumber,
          quantity: Number(l.quantity),
          unit: l.unit,
          piItemId: l.piItemId || null,
        })),
      });
      if (res?.success && (res.data?.success || res.data?.id || res.id)) {
        const out = res.data || res;
        if (out.pendingApproval) {
          addToast('info', 'Subcontract Challan submitted for Admin approval');
        } else {
          addToast('success', `Subcontract Challan ${out.challanNumber} created!`);
          try { await window.kadal.challans.exportPdf(out.id); } catch (e) {}
        }
        setPreviewMode(false);
        setChallanLines([]);
        setSelectedPiId('');
        setForm({ receiverId: '', receiverName: '', receiverContact: '', receiverAddress: '', truckNumber: '', notes: '' });
        setChallanSubTab('history');
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.data?.error || res?.error || 'Failed to create Subcontract Challan');
      }
    } catch (err) {
      addToast('error', err.message || 'Error creating Subcontract Challan');
    }
    setSavingChallan(false);
  };

  const handleCancelChallan = async (ch) => {
    const ok = await showConfirm({
      title: 'Cancel Subcontract Challan',
      message: `Cancel Challan "${ch.challan_number}" and return items back to Subcontract Stock?`,
      type: 'danger',
      confirmText: 'Cancel Challan',
    });
    if (!ok) return;
    const res = await window.kadal.challans.cancel(ch.id, 'Cancelled from Subcontract module');
    if (res?.success) {
      addToast('success', `Challan ${ch.challan_number} cancelled and stock restored`);
      await loadData();
      if (onDataChanged) onDataChanged();
    } else {
      addToast('error', res?.error || 'Failed to cancel challan');
    }
  };

  // ==================== DELIVERY / RECIPIENT RECEIPT HANDLERS ====================
  const activeDeliveryChallans = useMemo(() => {
    return challans.filter(c => {
      if (c.status !== 'ACTIVE') return false;
      const st = (c.received_status || 'PENDING').toUpperCase();
      if (receiptFilter !== 'ALL' && st !== receiptFilter) return false;
      return true;
    });
  }, [challans, receiptFilter]);

  const openReceiveModal = async (ch) => {
    try {
      const res = await window.kadal.challans.getById(ch.id);
      const full = res?.success ? res.data : ch;
      setReceivingChallan(full);
      setReceivedByName(user?.fullName || user?.username || full.receiver_name || 'Recipient Officer');
      setReceivedDate(new Date().toISOString().split('T')[0]);
      setReceivedNotes('');
      setReceivingRows((full.items || []).map(it => {
        const shipped = Number(it.quantity || 0);
        const defRecv = it.received_quantity !== null && it.received_quantity !== undefined && Number(it.received_quantity) > 0
          ? Number(it.received_quantity)
          : shipped;
        return {
          id: it.id,
          itemName: it.item_name || it.name,
          itemCode: it.item_code,
          unit: it.unit || 'PCS',
          quantity: shipped,
          receivedQuantity: defRecv,
          rejectionQuantity: Math.max(0, shipped - defRecv),
        };
      }));
    } catch (e) {
      addToast('error', 'Failed to load challan items for receipt');
    }
  };

  const handleConfirmRecipientReceive = async () => {
    if (!receivingChallan) return;
    if (!receivedByName.trim()) { addToast('error', 'Enter Recipient / Officer Name'); return; }
    setSubmittingReceipt(true);
    try {
      const res = await window.kadal.challans.receive(receivingChallan.id, {
        receivedBy: receivedByName.trim(),
        receivedAt: receivedDate ? new Date(receivedDate).toISOString() : new Date().toISOString(),
        receivedNotes: receivedNotes.trim(),
        items: receivingRows.map(r => ({
          id: r.id,
          quantity: r.quantity,
          receivedQuantity: Number(r.receivedQuantity) || 0,
          rejectionQuantity: Number(r.rejectionQuantity) || 0,
        })),
      });
      if (res?.success) {
        const st = res.data?.receivedStatus || res.receivedStatus || 'RECEIVED';
        addToast('success', `Delivery Challan ${receivingChallan.challan_number} confirmed as ${st} by Recipient!`);
        setReceivingChallan(null);
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || 'Failed to record recipient receipt');
      }
    } catch (err) {
      addToast('error', err.message || 'Error confirming recipient receipt');
    }
    setSubmittingReceipt(false);
  };

  // ==================== RENDER: DELIVERY / RECEIPT MODE ====================
  if (mode === 'delivery') {
    return (
      <div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="toolbar-left" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {['ALL', 'PENDING', 'PARTIAL', 'RECEIVED'].map(st => (
              <button
                key={st}
                className={`btn btn-sm ${receiptFilter === st ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setReceiptFilter(st)}
              >
                {st === 'ALL' ? 'All Dispatched' : st}
              </button>
            ))}
          </div>
          <div className="toolbar-right" style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-outline btn-sm" onClick={loadData}><RefreshCw size={14} /></button>
            {onJumpToStage && (
              <button className="btn btn-primary btn-sm" onClick={() => onJumpToStage('gate-pass')}>
                <Truck size={14} /> Gate Pass →
              </button>
            )}
          </div>
        </div>

        <div style={{ padding: '10px 14px', background: 'rgba(99,102,241,0.08)', border: '1px solid var(--border)', borderRadius: 8, marginBottom: 14, fontSize: 12 }}>
          <strong>Delivery & Recipient Receipt Policy:</strong> Commercial Bill generation in the <strong>Bill</strong> tab unlocks automatically only after <strong>100% of the Subcontract PI quantities are confirmed received from the Recipient side</strong>.
        </div>

        {loading ? (
          <div className="loading"><div className="spinner"></div></div>
        ) : activeDeliveryChallans.length === 0 ? (
          <div className="empty-state">
            <PackageCheck size={46} strokeWidth={1.2} />
            <h3>No Subcontract Deliveries in This Filter</h3>
            <p>Create a Subcontract Challan first, then confirm delivery & recipient receipt here (or from the Recipient Portal).</p>
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Challan No</th>
                  <th>Date</th>
                  <th>Client / Receiver</th>
                  <th>Truck Number</th>
                  <th>Linked PI</th>
                  <th className="text-right">Shipped Qty</th>
                  <th>Recipient Receipt Status</th>
                  <th>Received By</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {activeDeliveryChallans.map(ch => {
                  const recSt = (ch.received_status || 'PENDING').toUpperCase();
                  return (
                    <tr key={ch.id}>
                      <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{ch.challan_number}</td>
                      <td style={{ fontSize: 12 }}>{ch.challan_date ? new Date(ch.challan_date).toLocaleDateString('en-GB') : '-'}</td>
                      <td style={{ fontWeight: 600 }}>{ch.receiver_name}</td>
                      <td className="text-mono">{ch.truck_number || '-'}</td>
                      <td className="text-mono" style={{ fontSize: 12 }}>{ch.pi_numbers_label || ch.pi_number || (ch.pi_id ? `PI #${ch.pi_id}` : 'Standalone')}</td>
                      <td className="text-right text-mono fw-bold">{ch.total_quantity || 0}</td>
                      <td>
                        <span className={`badge ${recSt === 'RECEIVED' ? 'badge-success' : recSt === 'PARTIAL' ? 'badge-warning' : 'badge-info'}`}>
                          {recSt}
                        </span>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {ch.received_by ? `${ch.received_by} (${ch.received_at ? new Date(ch.received_at).toLocaleDateString('en-GB') : ''})` : '-'}
                      </td>
                      <td className="text-right">
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button className="btn btn-primary btn-xs" onClick={() => openReceiveModal(ch)}>
                            <CheckCircle size={12} /> {recSt === 'RECEIVED' ? 'Update Receipt' : 'Confirm Recipient Receive'}
                          </button>
                          {recSt !== 'PENDING' && (
                            <button
                              className="btn btn-outline btn-xs"
                              onClick={async () => {
                                const r = await window.kadal.challans.getById(ch.id);
                                setViewingSlip(r?.success ? r.data : ch);
                              }}
                            >
                              <Printer size={12} /> Slip
                            </button>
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

        {/* Confirm Recipient Receive Modal */}
        {receivingChallan && (
          <div className="modal-overlay" onClick={() => setReceivingChallan(null)}>
            <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h3 className="modal-title">Confirm Recipient Side Receipt — {receivingChallan.challan_number}</h3>
                <button className="btn-control btn-close" onClick={() => setReceivingChallan(null)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">Received By (Recipient Officer) *</label>
                    <input className="form-input" value={receivedByName} onChange={e => setReceivedByName(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ maxWidth: 180 }}>
                    <label className="form-label">Received Date</label>
                    <input type="date" className="form-input" value={receivedDate} onChange={e => setReceivedDate(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Receipt Notes</label>
                    <input className="form-input" value={receivedNotes} onChange={e => setReceivedNotes(e.target.value)} placeholder="Optional delivery remarks..." />
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong style={{ fontSize: 13 }}>Delivered Subcontract Items</strong>
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    onClick={() => setReceivingRows(prev => prev.map(r => ({ ...r, receivedQuantity: r.quantity, rejectionQuantity: 0 })))}
                  >
                    Mark 100% Full Receive
                  </button>
                </div>

                <div className="table-wrapper">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Item</th>
                        <th className="text-right">Dispatched Qty</th>
                        <th style={{ width: 140 }}>Received Qty *</th>
                        <th className="text-right">Shortage / Rejection</th>
                      </tr>
                    </thead>
                    <tbody>
                      {receivingRows.map((r, idx) => (
                        <tr key={r.id}>
                          <td className="text-mono">{r.itemCode}</td>
                          <td style={{ fontWeight: 600 }}>{r.itemName}</td>
                          <td className="text-right text-mono">{r.quantity} {r.unit}</td>
                          <td>
                            <input
                              type="number"
                              min="0"
                              max={r.quantity}
                              step="any"
                              className="form-input text-right"
                              value={r.receivedQuantity}
                              onChange={e => {
                                const val = Math.max(0, Number(e.target.value) || 0);
                                setReceivingRows(prev => prev.map((row, i) => i === idx ? {
                                  ...row,
                                  receivedQuantity: val,
                                  rejectionQuantity: Math.max(0, row.quantity - val),
                                } : row));
                              }}
                            />
                          </td>
                          <td className="text-right text-mono" style={{ color: r.rejectionQuantity > 0 ? 'var(--danger)' : 'var(--success)' }}>
                            {r.rejectionQuantity} {r.unit}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-outline" onClick={() => setReceivingChallan(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleConfirmRecipientReceive} disabled={submittingReceipt}>
                  {submittingReceipt ? 'Confirming...' : 'Confirm Recipient Receipt'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Printable Delivery Receipt Slip */}
        {viewingSlip && (
          <div className="modal-overlay" onClick={() => setViewingSlip(null)}>
            <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h3 className="modal-title">Subcontract Delivery Receipt Slip — {viewingSlip.challan_number}</h3>
                <button className="btn-control btn-close" onClick={() => setViewingSlip(null)}>✕</button>
              </div>
              <div className="modal-body">
                <div className="challan-preview">
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                    <div>
                      <h3 style={{ margin: 0 }}>{settings?.company_name || 'K.A. DESIGN ACCESSORIES LTD.'}</h3>
                      <div style={{ fontSize: 12 }}>SUBCONTRACT DELIVERY RECEIPT ACKNOWLEDGMENT</div>
                    </div>
                    <div style={{ textAlign: 'right', fontSize: 12 }}>
                      <div><strong>Challan:</strong> {viewingSlip.challan_number}</div>
                      <div><strong>Truck No:</strong> {viewingSlip.truck_number || '-'}</div>
                      <div><strong>Status:</strong> {viewingSlip.received_status}</div>
                    </div>
                  </div>
                  <div style={{ fontSize: 12, marginBottom: 12 }}>
                    <strong>Client / Recipient:</strong> {viewingSlip.receiver_name} | <strong>Received By:</strong> {viewingSlip.received_by || '-'}
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr><th>#</th><th>Item</th><th className="text-right">Shipped</th><th className="text-right">Received</th><th className="text-right">Shortage</th></tr>
                    </thead>
                    <tbody>
                      {(viewingSlip.items || []).map((it, idx) => (
                        <tr key={it.id || idx}>
                          <td>{idx + 1}</td>
                          <td>{it.item_name} ({it.item_code})</td>
                          <td className="text-right text-mono">{it.quantity} {it.unit}</td>
                          <td className="text-right text-mono fw-bold">{it.received_quantity ?? 0} {it.unit}</td>
                          <td className="text-right text-mono">{it.rejection_quantity ?? 0} {it.unit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-outline" onClick={() => window.print()}><Printer size={14} /> Print Slip</button>
                <button className="btn btn-primary" onClick={() => setViewingSlip(null)}>Close</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==================== RENDER: CHALLAN MODE ====================
  if (previewMode) {
    return (
      <div>
        <button className="btn btn-outline btn-sm mb-4" onClick={() => setPreviewMode(false)}>← Back to Edit Challan</button>
        <div className="challan-preview">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 20 }}>{settings?.company_name || 'K.A. DESIGN ACCESSORIES LTD.'}</h2>
              {settings?.company_address && <p style={{ fontSize: 12, margin: '4px 0' }}>{settings.company_address}</p>}
            </div>
            <div style={{ textAlign: 'right' }}>
              <h3 style={{ color: '#6366f1', margin: 0 }}>SUBCONTRACT DELIVERY CHALLAN</h3>
              <p style={{ margin: '4px 0' }}>No: <strong>{nextChallanNo}</strong></p>
              <p style={{ margin: '2px 0' }}>Date: {new Date().toLocaleDateString('en-GB')}</p>
              <p style={{ margin: '2px 0', fontWeight: 700 }}>Truck No: {form.truckNumber}</p>
              {selectedPi && <p style={{ margin: '2px 0', color: 'var(--accent)', fontWeight: 600 }}>Ref PI: {selectedPi.pi_number}</p>}
            </div>
          </div>
          <div style={{ marginBottom: 14, fontSize: 13 }}>
            <div><strong>To:</strong> {form.receiverName}</div>
            {form.receiverContact && <div><strong>Contact:</strong> {form.receiverContact}</div>}
            {form.receiverAddress && <div><strong>Address:</strong> {form.receiverAddress}</div>}
            <div><strong>Truck Number:</strong> {form.truckNumber}</div>
          </div>
          <table className="data-table">
            <thead>
              <tr><th>#</th><th>Item</th><th>SC Code</th><th>Size / Color</th><th>Buyer</th><th>Order No</th><th className="text-right">Qty</th><th>Unit</th></tr>
            </thead>
            <tbody>
              {challanLines.map((l, idx) => (
                <tr key={l.itemId}>
                  <td>{idx + 1}</td>
                  <td style={{ fontWeight: 600 }}>{l.itemName}</td>
                  <td className="text-mono">{l.itemCode}</td>
                  <td>{[l.size, l.color].filter(Boolean).join(' / ') || '-'}</td>
                  <td>{l.buyerName || '-'}</td>
                  <td>{l.orderNumber || '-'}</td>
                  <td className="text-right text-mono fw-bold">{l.quantity}</td>
                  <td>{l.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 18, fontSize: 12 }}><strong>Notes:</strong> {form.notes || 'None'}</div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
          <button className="btn btn-outline" onClick={() => window.print()}><Printer size={14} /> Print</button>
          <button className="btn btn-outline" onClick={() => setPreviewMode(false)}>Edit</button>
          <button className="btn btn-primary" onClick={handleSaveChallan} disabled={savingChallan}>
            {savingChallan ? 'Creating...' : 'Confirm & Create Subcontract Challan'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="toolbar-left" style={{ display: 'flex', gap: 8 }}>
          <button className={`btn btn-sm ${challanSubTab === 'create' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setChallanSubTab('create')}>
            <Plus size={14} /> Create Subcontract Challan
          </button>
          <button className={`btn btn-sm ${challanSubTab === 'history' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setChallanSubTab('history')}>
            <ClipboardList size={14} /> Subcontract Challan History ({challans.length})
          </button>
        </div>
        <div className="toolbar-right">
          <button className="btn btn-outline btn-sm" onClick={loadData}><RefreshCw size={14} /></button>
        </div>
      </div>

      {challanSubTab === 'create' ? (
        <div className="card">
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 className="card-title">New Subcontract Delivery Challan</h3>
            <span className="badge badge-info text-mono">{nextChallanNo}</span>
          </div>

          <div style={{ padding: 14, background: 'var(--bg-tertiary)', borderRadius: 8, marginBottom: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <label className="form-label">Link to Subcontract Proforma Invoice (PI)</label>
              <select className="form-select" value={selectedPiId} onChange={e => handleSelectPi(e.target.value)}>
                <option value="">-- Optional: Select Active Subcontract PI (Auto-links on item select) --</option>
                {pis.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.pi_number} — {p.applicant_name} {p.buyer ? `(Buyer: ${p.buyer})` : ''} [{p.status}]
                  </option>
                ))}
              </select>
            </div>
            {selectedPi && (
              <button type="button" className="btn btn-primary btn-sm" onClick={handleImportFromPi}>
                <Layers size={14} /> Import Produced Items from PI
              </button>
            )}
          </div>

          <div className="form-row">
            <div className="form-group" style={{ flex: 1.4 }}>
              <label className="form-label">Select Receiver / Client *</label>
              <select
                className="form-select"
                value={form.receiverId}
                onChange={e => {
                  const rid = e.target.value;
                  const rec = recipients.find(r => String(r.id) === String(rid));
                  if (rec) {
                    setForm(prev => ({
                      ...prev,
                      receiverId: rec.id,
                      receiverName: rec.name,
                      receiverContact: rec.contact_info || prev.receiverContact,
                      receiverAddress: rec.receiver_address || prev.receiverAddress,
                    }));
                  } else {
                    setForm(prev => ({ ...prev, receiverId: '', receiverName: '' }));
                  }
                }}
              >
                <option value="">-- Select Managed Receiver --</option>
                {recipients.map(r => <option key={r.id} value={r.id}>{r.name} ({r.type})</option>)}
              </select>
            </div>
            <SuggestionInput
              label="Contact Person / Phone"
              value={form.receiverContact}
              onChange={v => setForm(prev => ({ ...prev, receiverContact: v }))}
              suggestions={contactSuggestions}
              placeholder="Contact person / phone"
            />
          </div>

          <div className="form-row">
            <div style={{ flex: 1.4 }}>
              <SuggestionInput
                label="Delivery Address"
                value={form.receiverAddress}
                onChange={v => setForm(prev => ({ ...prev, receiverAddress: v }))}
                suggestions={addressSuggestions}
                placeholder="Delivery address..."
              />
            </div>
            <SuggestionInput
              label="Truck Number"
              required
              error={truckError}
              value={form.truckNumber}
              onChange={v => {
                if (String(v || '').trim()) setTruckError('');
                setForm(prev => ({ ...prev, truckNumber: v }));
              }}
              suggestions={truckSuggestions}
              placeholder="Enter Truck Number (Mandatory)..."
            />
          </div>

          <div className="form-group">
            <label className="form-label">Add Produced Subcontract Item to Deliver</label>
            <select className="form-select" value={pickItemId} onChange={e => handleAddSingleItem(e.target.value)}>
              <option value="">-- Select Subcontract Product in Stock --</option>
              {deliverableItems.map(it => (
                <option key={it.id} value={it.id} disabled={!(Number(it.current_stock) > 0)}>
                  [{it.item_code}] {it.name} | Ord: {it.order_number || '-'} | Stock: {it.current_stock || 0} {it.unit}
                </option>
              ))}
            </select>
          </div>

          <div className="table-wrapper" style={{ marginBottom: 14 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>SC Code</th>
                  <th>Item</th>
                  <th>Order No</th>
                  <th className="text-right">Order Qty</th>
                  <th className="text-right">Available Stock</th>
                  <th style={{ width: 130 }}>Delivery Qty *</th>
                  <th>Unit</th>
                  <th style={{ width: 44 }}></th>
                </tr>
              </thead>
              <tbody>
                {challanLines.length === 0 ? (
                  <tr><td colSpan={8} className="text-center text-muted" style={{ padding: 22 }}>Import from a Subcontract PI or select produced Subcontract items above.</td></tr>
                ) : challanLines.map((l, idx) => (
                  <tr key={l.itemId}>
                    <td className="text-mono">{l.itemCode}</td>
                    <td style={{ fontWeight: 600 }}>{l.itemName}</td>
                    <td>{l.orderNumber || '-'}</td>
                    <td className="text-right text-mono">{l.orderQuantity || '-'}</td>
                    <td className="text-right text-mono fw-bold" style={{ color: 'var(--success)' }}>{l.available}</td>
                    <td>
                      <input
                        type="number"
                        min="1"
                        max={l.available}
                        step="any"
                        className="form-input text-right"
                        value={l.quantity}
                        onChange={e => setChallanLines(prev => prev.map((row, i) => i === idx ? { ...row, quantity: Number(e.target.value) } : row))}
                      />
                    </td>
                    <td>{l.unit}</td>
                    <td>
                      <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setChallanLines(prev => prev.filter((_, i) => i !== idx))}>
                        <Trash2 size={14} color="var(--danger)" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="form-group">
            <label className="form-label">Challan Notes</label>
            <input className="form-input" value={form.notes} onChange={e => setForm(prev => ({ ...prev, notes: e.target.value }))} placeholder="Optional delivery notes..." />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
            <button
              className="btn btn-outline"
              onClick={() => { if (validateChallanHeader()) setPreviewMode(true); }}
              disabled={challanLines.length === 0}
            >
              Preview Challan
            </button>
            <button className="btn btn-primary" onClick={handleSaveChallan} disabled={savingChallan || challanLines.length === 0}>
              {savingChallan ? 'Saving...' : 'Create Subcontract Challan'}
            </button>
          </div>
        </div>
      ) : (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Challan No</th>
                <th>Date</th>
                <th>Client / Receiver</th>
                <th>Truck No</th>
                <th>Items</th>
                <th className="text-right">Total Qty</th>
                <th>Status</th>
                <th>Receipt Status</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {challans.length === 0 ? (
                <tr><td colSpan={9} className="text-center text-muted" style={{ padding: 28 }}>No Subcontract Challans created yet.</td></tr>
              ) : challans.map(ch => (
                <tr key={ch.id}>
                  <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{ch.challan_number}</td>
                  <td style={{ fontSize: 12 }}>{ch.challan_date ? new Date(ch.challan_date).toLocaleDateString('en-GB') : '-'}</td>
                  <td style={{ fontWeight: 600 }}>{ch.receiver_name}</td>
                  <td className="text-mono">{ch.truck_number || '-'}</td>
                  <td style={{ fontSize: 12, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ch.item_names || '-'}</td>
                  <td className="text-right text-mono fw-bold">{ch.total_quantity || 0}</td>
                  <td>
                    <span className={`badge ${ch.status === 'ACTIVE' ? 'badge-success' : 'badge-danger'}`}>{ch.status}</span>
                  </td>
                  <td>
                    <span className={`badge ${(ch.received_status || 'PENDING') === 'RECEIVED' ? 'badge-success' : 'badge-warning'}`}>
                      {ch.received_status || 'PENDING'}
                    </span>
                  </td>
                  <td className="text-right">
                    <div style={{ display: 'inline-flex', gap: 4 }}>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="Export Challan PDF"
                        onClick={async () => {
                          try { await window.kadal.challans.exportPdf(ch.id); } catch (e) { addToast('error', e.message); }
                        }}
                      >
                        <FileText size={14} />
                      </button>
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="Export Challan Excel"
                        onClick={async () => {
                          try { await window.kadal.challans.exportExcel(ch.id); } catch (e) { addToast('error', e.message); }
                        }}
                      >
                        <FileSpreadsheet size={14} />
                      </button>
                      {ch.status === 'ACTIVE' && (
                        <button className="btn btn-ghost btn-icon btn-sm" title="Cancel Challan" onClick={() => handleCancelChallan(ch)}>
                          <XCircle size={14} color="var(--danger)" />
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
