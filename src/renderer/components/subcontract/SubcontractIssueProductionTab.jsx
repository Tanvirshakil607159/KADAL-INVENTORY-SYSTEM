import React, { useState, useEffect, useCallback, useMemo } from 'react';
import useStore from '../../store/useStore';
import {
  Send, Plus, Trash2, Eye, FileText, FileSpreadsheet, Hammer, History,
  RefreshCw, Lock, RotateCcw, CheckCircle2, AlertTriangle
} from 'lucide-react';
import { todayLocal } from '../../utils/localDate';

export default function SubcontractIssueProductionTab({ mode = 'issue', onDataChanged, onJumpToStage }) {
  const { addToast, showConfirm, user } = useStore();
  const isAdmin = ['Admin', 'Super Admin'].includes(user?.roleName || user?.role_name);

  const [issues, setIssues] = useState([]);
  const [productionHistory, setProductionHistory] = useState([]);
  const [subcontractItems, setSubcontractItems] = useState([]);
  const [recipients, setRecipients] = useState([]);
  const [pendingApprovals, setPendingApprovals] = useState([]);
  const [nextIssueId, setNextIssueId] = useState('SC-ISS-...');
  const [loading, setLoading] = useState(true);

  // Issue Form State
  const [showCreateIssue, setShowCreateIssue] = useState(false);
  const [recipientId, setRecipientId] = useState('');
  const [issueDate, setIssueDate] = useState(() => todayLocal());
  const [remarks, setRemarks] = useState('');
  const [selectedTargets, setSelectedTargets] = useState([]);
  const [selectedRawMaterials, setSelectedRawMaterials] = useState([]);
  const [targetPickId, setTargetPickId] = useState('');
  const [rawPickId, setRawPickId] = useState('');
  const [submittingIssue, setSubmittingIssue] = useState(false);

  // Issue Detail & Reissue Modal
  const [detailIssue, setDetailIssue] = useState(null);
  const [reissueList, setReissueList] = useState([]);
  const [reissuePickId, setReissuePickId] = useState('');
  const [savingReissue, setSavingReissue] = useState(false);

  // Production Entry State
  const [prodSubTab, setProdSubTab] = useState('entry'); // 'entry' | 'history'
  const [selectedProdIssueId, setSelectedProdIssueId] = useState('');
  const [selectedProdIssue, setSelectedProdIssue] = useState(null);
  const [prodRawRows, setProdRawRows] = useState([]);
  const [prodTargetRows, setProdTargetRows] = useState([]);
  const [entryMode, setEntryMode] = useState('fractional'); // 'fractional' | 'reconciliation'
  const [prodRemarks, setProdRemarks] = useState('');
  const [submittingProd, setSubmittingProd] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [issRes, prodRes, itRes, recRes, nextRes, appRes] = await Promise.all([
        window.kadal.issues.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.production.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.items.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.recipients.getAll().catch(() => ({ success: false })),
        window.kadal.issues.getNextId({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.approvals.getAll({ status: 'PENDING' }).catch(() => ({ success: false })),
      ]);
      if (issRes?.success) setIssues(issRes.data || []);
      if (prodRes?.success) setProductionHistory(prodRes.data || []);
      if (itRes?.success) setSubcontractItems(itRes.data || []);
      if (recRes?.success) setRecipients(recRes.data || []);
      if (nextRes?.success && nextRes.data) setNextIssueId(nextRes.data);
      if (appRes?.success) setPendingApprovals(appRes.data || []);
    } catch (e) {
      addToast('error', 'Failed to load Subcontract issue/production data');
    }
    setLoading(false);
  }, [addToast]);

  useEffect(() => { loadData(); }, [loadData]);

  const factoryRecipients = useMemo(() => {
    const factories = recipients.filter(r => r.type === 'FACTORY');
    return factories.length > 0 ? factories : recipients;
  }, [recipients]);

  const rawMaterialItems = useMemo(() => {
    return subcontractItems.filter(i => i.subcontract_role === 'RAW');
  }, [subcontractItems]);

  const targetProductItems = useMemo(() => {
    return subcontractItems.filter(i => i.subcontract_role === 'PRODUCT');
  }, [subcontractItems]);

  // Target Item single-production-issue lock map
  const lockedTargetMap = useMemo(() => {
    const map = {};
    for (const iss of issues) {
      const ids = Array.isArray(iss.target_item_ids) && iss.target_item_ids.length > 0
        ? iss.target_item_ids
        : (iss.produced_item_id ? [Number(iss.produced_item_id)] : []);
      ids.forEach(rawId => {
        const tid = Number(rawId);
        if (tid && !map[tid]) {
          map[tid] = { issueId: iss.issue_id, recipientName: iss.recipient_name, pending: false };
        }
      });
    }
    for (const req of pendingApprovals) {
      if (req.type !== 'CREATE_ISSUE') continue;
      const d = typeof req.data === 'string' ? (() => { try { return JSON.parse(req.data); } catch { return {}; } })() : (req.data || {});
      const ids = Array.isArray(d.producedItemIds) ? d.producedItemIds : (d.producedItemId ? [d.producedItemId] : []);
      ids.map(Number).filter(Boolean).forEach(tid => {
        if (!map[tid]) map[tid] = { issueId: 'Pending Approval', recipientName: d.recipientName || '', pending: true };
      });
    }
    return map;
  }, [issues, pendingApprovals]);

  const handleAddTarget = (idStr) => {
    setTargetPickId('');
    const id = Number(idStr);
    if (!id) return;
    if (lockedTargetMap[id]) {
      const lock = lockedTargetMap[id];
      addToast('error', `Target Product is already issued in ${lock.issueId}. Only Reissue is allowed on ${lock.issueId}.`);
      return;
    }
    if (selectedTargets.some(t => Number(t.id) === id)) return;
    const found = targetProductItems.find(t => Number(t.id) === id);
    if (found) setSelectedTargets(prev => [...prev, found]);
  };

  const handleAddRaw = (idStr) => {
    setRawPickId('');
    const id = Number(idStr);
    if (!id) return;
    if (selectedRawMaterials.some(r => Number(r.itemId) === id)) return;
    const found = rawMaterialItems.find(r => Number(r.id) === id);
    if (!found) return;
    if (!(Number(found.current_stock) > 0)) {
      addToast('warning', `"${found.name}" has 0 stock. Receive raw material from Client first.`);
      return;
    }
    setSelectedRawMaterials(prev => [
      ...prev,
      {
        itemId: found.id,
        name: found.name,
        itemCode: found.item_code,
        unit: found.unit || 'pcs',
        currentStock: Number(found.current_stock) || 0,
        quantity: Math.min(1, Number(found.current_stock) || 1),
        styleNo: found.style_name || '',
        orderNumber: found.order_number || '',
        purchaseNo: found.purchase_no || '',
        clientName: found.subcontract_client || '',
      }
    ]);
  };

  const handleCreateIssue = async () => {
    if (!recipientId) { addToast('error', 'Select a Factory recipient'); return; }
    if (selectedTargets.length === 0) { addToast('error', 'Select at least one Subcontract Target Product to produce'); return; }
    if (selectedRawMaterials.length === 0) { addToast('error', 'Add at least one Client Raw Material to issue'); return; }

    for (const t of selectedTargets) {
      if (lockedTargetMap[Number(t.id)]) {
        addToast('error', `"${t.name}" is already issued in ${lockedTargetMap[Number(t.id)].issueId}. Use Reissue instead.`);
        return;
      }
    }
    for (const r of selectedRawMaterials) {
      if (!(Number(r.quantity) > 0)) { addToast('error', `Enter valid quantity for ${r.name}`); return; }
      if (Number(r.quantity) > Number(r.currentStock)) {
        addToast('error', `Insufficient stock for ${r.name}. Available: ${r.currentStock}`);
        return;
      }
    }

    const rec = recipients.find(r => String(r.id) === String(recipientId));
    setSubmittingIssue(true);
    try {
      const res = await window.kadal.issues.create({
        isSubcontract: true,
        issueType: 'FACTORY',
        recipientId: Number(recipientId),
        recipientName: rec?.name || 'Factory',
        issueDate,
        isReturnable: true,
        remarks,
        producedItemId: selectedTargets[0]?.id,
        producedItemIds: selectedTargets.map(t => t.id),
        items: selectedRawMaterials.map(r => ({
          itemId: r.itemId,
          name: r.name,
          itemCode: r.itemCode,
          quantity: Number(r.quantity),
          unit: r.unit,
          currentStock: r.currentStock,
          styleNo: r.styleNo,
          orderNumber: r.orderNumber,
          purchaseNo: r.purchaseNo,
        })),
      });
      if (res?.success) {
        const pending = Boolean(res.pendingApproval || res.data?.pendingApproval);
        const createdId = res.data?.issueId || res.issueId || nextIssueId;
        addToast('success', pending ? 'Subcontract Issue submitted for Admin approval!' : `Subcontract Issue ${createdId} created!`);
        setSelectedTargets([]);
        setSelectedRawMaterials([]);
        setRemarks('');
        setShowCreateIssue(false);
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || res?.data?.error || 'Failed to create Subcontract Issue');
      }
    } catch (err) {
      addToast('error', err.message || 'Error creating Subcontract Issue');
    }
    setSubmittingIssue(false);
  };

  const openIssueDetails = async (iss) => {
    try {
      const res = await window.kadal.issues.getById(iss.id);
      if (res?.success && res.data) setDetailIssue(res.data);
      else setDetailIssue(iss);
      setReissueList([]);
    } catch (e) {
      setDetailIssue(iss);
    }
  };

  const handleAddReissueItem = (idStr) => {
    setReissuePickId('');
    const id = Number(idStr);
    if (!id) return;
    if (reissueList.some(r => Number(r.itemId) === id)) return;
    const found = rawMaterialItems.find(r => Number(r.id) === id);
    if (!found || !(Number(found.current_stock) > 0)) {
      addToast('warning', 'Selected raw material has 0 available stock');
      return;
    }
    setReissueList(prev => [
      ...prev,
      {
        itemId: found.id,
        name: found.name,
        itemCode: found.item_code,
        unit: found.unit || 'pcs',
        currentStock: Number(found.current_stock) || 0,
        quantity: 1,
        styleNo: found.style_name || '',
        orderNumber: found.order_number || '',
        purchaseNo: found.purchase_no || '',
      }
    ]);
  };

  const handleSubmitReissue = async () => {
    if (!detailIssue || reissueList.length === 0) return;
    for (const r of reissueList) {
      if (!(Number(r.quantity) > 0) || Number(r.quantity) > Number(r.currentStock)) {
        addToast('error', `Invalid quantity for ${r.name} (Available: ${r.currentStock})`);
        return;
      }
    }
    setSavingReissue(true);
    try {
      const res = await window.kadal.issues.addItems({
        issueId: detailIssue.id,
        items: reissueList,
      });
      if (res?.success) {
        const pending = Boolean(res.pendingApproval || res.data?.pendingApproval);
        addToast('success', pending ? 'Reissue request sent for Admin approval!' : `Reissued ${reissueList.length} raw material(s) to ${detailIssue.issue_id}!`);
        setReissueList([]);
        const refreshed = await window.kadal.issues.getById(detailIssue.id);
        if (refreshed?.success) setDetailIssue(refreshed.data);
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || 'Reissue failed');
      }
    } catch (err) {
      addToast('error', err.message || 'Reissue failed');
    }
    setSavingReissue(false);
  };

  // ==================== PRODUCTION HANDLERS ====================
  const activeIssuesForProduction = useMemo(() => {
    return issues.filter(i => i.status !== 'RETURNED');
  }, [issues]);

  const handleSelectProductionIssue = async (idStr) => {
    setSelectedProdIssueId(idStr);
    if (!idStr) {
      setSelectedProdIssue(null);
      setProdRawRows([]);
      setProdTargetRows([]);
      return;
    }
    try {
      const res = await window.kadal.issues.getById(Number(idStr));
      if (!res?.success || !res.data) return;
      const full = res.data;
      setSelectedProdIssue(full);

      const rawRows = (full.items || []).map(ii => {
        const remaining = Math.max(
          0,
          Number(ii.quantity || 0) -
          Number(ii.consumed_quantity || 0) -
          Number(ii.returned_quantity || 0) -
          Number(ii.damage_quantity || 0) -
          Number(ii.rejected_quantity || 0)
        );
        return {
          ...ii,
          remaining,
          consumedQty: entryMode === 'reconciliation' ? remaining : 0,
          wastageQty: 0,
          returnQty: 0,
        };
      }).filter(r => r.remaining > 0);
      setProdRawRows(rawRows);

      const linkedProds = (full.produced_items && full.produced_items.length > 0)
        ? full.produced_items
        : (full.produced_item ? [full.produced_item] : []);

      setProdTargetRows(linkedProds.map(p => {
        const fresh = subcontractItems.find(x => Number(x.id) === Number(p.id)) || p;
        return {
          ...p,
          ...fresh,
          prodQty: '',
          wastQty: 0,
        };
      }));
    } catch (e) {
      addToast('error', 'Failed to load Subcontract issue details');
    }
  };

  const handleLogProduction = async () => {
    if (!selectedProdIssue) { addToast('error', 'Select an active Subcontract Issue'); return; }
    const activeTargets = prodTargetRows.filter(p => Number(p.prodQty) > 0 || Number(p.wastQty) > 0);
    if (activeTargets.length === 0) {
      addToast('error', 'Enter Produced Quantity (> 0) for at least one Target Product');
      return;
    }

    for (const r of prodRawRows) {
      const totalAccounted = Number(r.consumedQty || 0) + Number(r.wastageQty || 0) + Number(r.returnQty || 0);
      if (totalAccounted > r.remaining + 0.0001) {
        addToast('error', `Consumed + Wastage + Return (${totalAccounted}) exceeds remaining ${r.remaining} for ${r.item_name}`);
        return;
      }
      if (entryMode === 'reconciliation' && Math.abs(totalAccounted - r.remaining) > 0.001) {
        addToast('error', `In Full Reconciliation mode, account for all ${r.remaining} ${r.unit} of ${r.item_name}`);
        return;
      }
    }

    setSubmittingProd(true);
    try {
      const payload = {
        issueId: selectedProdIssue.id,
        producedProducts: activeTargets.map(t => ({
          productItemId: t.id,
          productName: t.name,
          productionQuantity: Number(t.prodQty) || 0,
          wastageQuantity: Number(t.wastQty) || 0,
        })),
        items: prodRawRows.map(r => ({
          issueItemId: r.id,
          consumedQty: Number(r.consumedQty) || 0,
          wastageQty: Number(r.wastageQty) || 0,
          returnQty: Number(r.returnQty) || 0,
        })),
        remarks: prodRemarks.trim() || `Subcontract Production from ${selectedProdIssue.issue_id}`,
      };

      const res = await window.kadal.production.createBatch(payload);
      if (res?.success) {
        addToast('success', 'Subcontract Production logged! Produced product stock updated.');
        setSelectedProdIssueId('');
        setSelectedProdIssue(null);
        setProdRawRows([]);
        setProdTargetRows([]);
        setProdRemarks('');
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || 'Failed to log production');
      }
    } catch (err) {
      addToast('error', err.message || 'Error logging production');
    }
    setSubmittingProd(false);
  };

  // ==================== RENDER: ISSUE MODE ====================
  if (mode === 'issue') {
    return (
      <div>
        <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="toolbar-left">
            <h3 style={{ margin: 0, fontSize: 16 }}>Issue Client Raw Materials for Subcontract Production</h3>
          </div>
          <div className="toolbar-right" style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-outline btn-sm" onClick={loadData}><RefreshCw size={14} /></button>
            <button className="btn btn-primary btn-sm" onClick={() => setShowCreateIssue(!showCreateIssue)}>
              <Plus size={15} /> {showCreateIssue ? 'Hide Issue Form' : `+ New Subcontract Issue (${nextIssueId})`}
            </button>
          </div>
        </div>

        {showCreateIssue && (
          <div className="card" style={{ marginBottom: 18 }}>
            <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 className="card-title">New Subcontract Factory Issue</h3>
              <span className="badge badge-info text-mono">{nextIssueId}</span>
            </div>

            <div className="form-row">
              <div className="form-group" style={{ flex: 1.5 }}>
                <label className="form-label">Select Factory *</label>
                <select className="form-select" value={recipientId} onChange={e => setRecipientId(e.target.value)}>
                  <option value="">-- Select Factory --</option>
                  {factoryRecipients.map(r => <option key={r.id} value={r.id}>{r.name} ({r.type})</option>)}
                </select>
              </div>
              <div className="form-group" style={{ maxWidth: 180 }}>
                <label className="form-label">Issue Date *</label>
                <input type="date" className="form-input" value={issueDate} onChange={e => setIssueDate(e.target.value)} />
              </div>
              <div className="form-group" style={{ flex: 1.5 }}>
                <label className="form-label">Remarks</label>
                <input className="form-input" value={remarks} onChange={e => setRemarks(e.target.value)} placeholder="Optional production instructions..." />
              </div>
            </div>

            {/* Step A: Target Finished Product(s) */}
            <div style={{ padding: 14, background: 'var(--bg-tertiary)', borderRadius: 8, marginBottom: 16 }}>
              <label className="form-label">1. Target Subcontract Product(s) to Be Produced * <span className="text-muted" style={{ fontWeight: 400 }}>(Each Target Item can only be issued once — use Reissue afterwards)</span></label>
              <select className="form-select" value={targetPickId} onChange={e => handleAddTarget(e.target.value)}>
                <option value="">-- Pick Subcontract Target Product --</option>
                {targetProductItems.map(t => {
                  const lock = lockedTargetMap[Number(t.id)];
                  return (
                    <option key={t.id} value={t.id} disabled={Boolean(lock)}>
                      [{t.item_code}] {t.name} | Ord: {t.order_number || '-'} | Style: {t.style_name || '-'} | Qty: {t.order_quantity || 0} {t.unit}
                      {lock ? ` — LOCKED (In ${lock.issueId}, Reissue Only)` : ''}
                    </option>
                  );
                })}
              </select>

              {selectedTargets.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                  {selectedTargets.map(t => (
                    <span key={t.id} className="badge badge-info" style={{ padding: '6px 10px', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span><strong>[{t.item_code}]</strong> {t.name} (Ord: {t.order_number || '-'}, Qty: {t.order_quantity || 0} {t.unit})</span>
                      <button type="button" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }} onClick={() => setSelectedTargets(prev => prev.filter(x => x.id !== t.id))}>✕</button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Step B: Client Raw Materials */}
            <div style={{ marginBottom: 16 }}>
              <label className="form-label">2. Client-Provided Raw Materials to Issue *</label>
              <select className="form-select" value={rawPickId} onChange={e => handleAddRaw(e.target.value)} style={{ marginBottom: 10 }}>
                <option value="">-- Pick Client Raw Material in Stock --</option>
                {rawMaterialItems.map(r => (
                  <option key={r.id} value={r.id} disabled={!(Number(r.current_stock) > 0)}>
                    [{r.item_code}] {r.name} {r.subcontract_client ? `(Client: ${r.subcontract_client})` : ''} — Stock: {r.current_stock} {r.unit}
                  </option>
                ))}
              </select>

              <div className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SC Code</th>
                      <th>Raw Material</th>
                      <th>Client</th>
                      <th className="text-right">Available Stock</th>
                      <th style={{ width: 130 }}>Issue Qty</th>
                      <th>Unit</th>
                      <th style={{ width: 44 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRawMaterials.length === 0 ? (
                      <tr><td colSpan={7} className="text-center text-muted" style={{ padding: 20 }}>Select Client Raw Materials from the dropdown above.</td></tr>
                    ) : selectedRawMaterials.map((r, idx) => (
                      <tr key={r.itemId}>
                        <td className="text-mono">{r.itemCode}</td>
                        <td style={{ fontWeight: 600 }}>{r.name}</td>
                        <td>{r.clientName || '-'}</td>
                        <td className="text-right text-mono fw-bold" style={{ color: 'var(--success)' }}>{r.currentStock}</td>
                        <td>
                          <input
                            type="number"
                            min="0.01"
                            max={r.currentStock}
                            step="any"
                            className="form-input text-right"
                            value={r.quantity}
                            onChange={e => setSelectedRawMaterials(prev => prev.map((row, i) => i === idx ? { ...row, quantity: e.target.value } : row))}
                          />
                        </td>
                        <td>{r.unit}</td>
                        <td>
                          <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setSelectedRawMaterials(prev => prev.filter((_, i) => i !== idx))}>
                            <Trash2 size={14} color="var(--danger)" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn btn-outline" onClick={() => setShowCreateIssue(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleCreateIssue} disabled={submittingIssue}>
                <Send size={14} /> {submittingIssue ? 'Issuing...' : 'Confirm & Issue Raw Materials'}
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="loading"><div className="spinner"></div></div>
        ) : issues.length === 0 ? (
          <div className="empty-state">
            <Send size={46} strokeWidth={1.2} />
            <h3>No Subcontract Production Issues Yet</h3>
            <p>Click <strong>+ New Subcontract Issue</strong> to issue Client Raw Materials to a Factory against Subcontract Target Products.</p>
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Issue No</th>
                  <th>Date</th>
                  <th>Factory</th>
                  <th className="text-right">Raw Items</th>
                  <th className="text-right">Total Issued Qty</th>
                  <th>Status</th>
                  <th>Remarks</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {issues.map(iss => (
                  <tr key={iss.id}>
                    <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{iss.issue_id}</td>
                    <td style={{ fontSize: 12 }}>{iss.issue_date ? new Date(iss.issue_date).toLocaleDateString('en-GB') : '-'}</td>
                    <td style={{ fontWeight: 600 }}>{iss.recipient_name}</td>
                    <td className="text-right text-mono">{iss.item_count || 0}</td>
                    <td className="text-right text-mono fw-bold">{Number(iss.total_quantity || 0).toLocaleString()}</td>
                    <td>
                      <span className={`badge ${iss.status === 'RETURNED' ? 'badge-success' : 'badge-warning'}`}>
                        {iss.status === 'RETURNED' ? 'RECONCILED' : iss.status}
                      </span>
                    </td>
                    <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{iss.remarks || '-'}</td>
                    <td className="text-right">
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        <button className="btn btn-outline btn-xs" onClick={() => openIssueDetails(iss)}>
                          <Eye size={13} /> View / Reissue
                        </button>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          title="Export Issue PDF"
                          onClick={async () => {
                            try { await window.kadal.issues.exportPdf(iss.id); } catch (e) { addToast('error', e.message); }
                          }}
                        >
                          <FileText size={14} />
                        </button>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          title="Export Issue Excel"
                          onClick={async () => {
                            try { await window.kadal.issues.exportExcel(iss.id); } catch (e) { addToast('error', e.message); }
                          }}
                        >
                          <FileSpreadsheet size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Issue Detail & Reissue Modal */}
        {detailIssue && (
          <div className="modal-overlay" onClick={() => setDetailIssue(null)}>
            <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
              <div className="modal-header">
                <h3 className="modal-title">Subcontract Issue {detailIssue.issue_id} — {detailIssue.recipient_name}</h3>
                <button className="btn-control btn-close" onClick={() => setDetailIssue(null)}>✕</button>
              </div>
              <div className="modal-body">
                {detailIssue.produced_items && detailIssue.produced_items.length > 0 && (
                  <div style={{ padding: 12, background: 'var(--bg-tertiary)', borderRadius: 8, marginBottom: 14 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Linked Target Product(s) (Locked to this Issue):</div>
                    {detailIssue.produced_items.map(p => (
                      <div key={p.id} style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Lock size={12} color="var(--accent)" />
                        <strong>[{p.item_code}] {p.name}</strong> — Order: {p.order_number || '-'} | Order Qty: {p.order_quantity || 0} {p.unit} | Current Stock: <strong>{p.current_stock ?? 0}</strong>
                      </div>
                    ))}
                  </div>
                )}

                <h4 style={{ fontSize: 13, marginBottom: 8 }}>Issued Client Raw Materials</h4>
                <div className="table-wrapper" style={{ marginBottom: 16 }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Raw Material</th>
                        <th className="text-right">Issued</th>
                        <th className="text-right">Consumed</th>
                        <th className="text-right">Wastage</th>
                        <th className="text-right">Returned</th>
                        <th className="text-right">Remaining</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detailIssue.items || []).map(ii => {
                        const rem = Math.max(0, Number(ii.quantity || 0) - Number(ii.consumed_quantity || 0) - Number(ii.damage_quantity || 0) - Number(ii.returned_quantity || 0));
                        return (
                          <tr key={ii.id}>
                            <td className="text-mono">{ii.item_code}</td>
                            <td style={{ fontWeight: 600 }}>{ii.item_name}</td>
                            <td className="text-right text-mono">{ii.quantity} {ii.unit}</td>
                            <td className="text-right text-mono">{ii.consumed_quantity || 0}</td>
                            <td className="text-right text-mono">{ii.damage_quantity || 0}</td>
                            <td className="text-right text-mono">{ii.returned_quantity || 0}</td>
                            <td className="text-right text-mono fw-bold">{rem}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Reissue Raw Materials Section */}
                <div style={{ padding: 14, border: '1px dashed var(--border)', borderRadius: 8 }}>
                  <h4 style={{ fontSize: 13, marginTop: 0, marginBottom: 8 }}><RotateCcw size={13} /> Reissue Additional Client Raw Materials to {detailIssue.issue_id}</h4>
                  <select className="form-select" value={reissuePickId} onChange={e => handleAddReissueItem(e.target.value)} style={{ marginBottom: 10 }}>
                    <option value="">-- Add Raw Material for Reissue --</option>
                    {rawMaterialItems.map(r => (
                      <option key={r.id} value={r.id} disabled={!(Number(r.current_stock) > 0)}>
                        [{r.item_code}] {r.name} — Available: {r.current_stock} {r.unit}
                      </option>
                    ))}
                  </select>
                  {reissueList.length > 0 && (
                    <>
                      <table className="data-table" style={{ marginBottom: 10 }}>
                        <thead>
                          <tr><th>Code</th><th>Material</th><th className="text-right">Stock</th><th style={{ width: 120 }}>Reissue Qty</th><th></th></tr>
                        </thead>
                        <tbody>
                          {reissueList.map((r, idx) => (
                            <tr key={r.itemId}>
                              <td className="text-mono">{r.itemCode}</td>
                              <td>{r.name}</td>
                              <td className="text-right text-mono">{r.currentStock}</td>
                              <td>
                                <input
                                  type="number"
                                  min="0.01"
                                  max={r.currentStock}
                                  step="any"
                                  className="form-input text-right"
                                  value={r.quantity}
                                  onChange={e => setReissueList(prev => prev.map((x, i) => i === idx ? { ...x, quantity: e.target.value } : x))}
                                />
                              </td>
                              <td>
                                <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setReissueList(prev => prev.filter((_, i) => i !== idx))}>
                                  <Trash2 size={13} color="var(--danger)" />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <button className="btn btn-primary btn-sm" onClick={handleSubmitReissue} disabled={savingReissue}>
                        {savingReissue ? 'Submitting...' : 'Confirm Reissue'}
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="modal-footer">
                {onJumpToStage && (
                  <button className="btn btn-primary" onClick={() => { setDetailIssue(null); onJumpToStage('production'); }}>
                    <Hammer size={14} /> Go to Log Production
                  </button>
                )}
                <button className="btn btn-outline" onClick={() => setDetailIssue(null)}>Close</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==================== RENDER: PRODUCTION MODE ====================
  return (
    <div>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="toolbar-left" style={{ display: 'flex', gap: 8 }}>
          <button className={`btn btn-sm ${prodSubTab === 'entry' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setProdSubTab('entry')}>
            <Hammer size={14} /> Log Subcontract Production
          </button>
          <button className={`btn btn-sm ${prodSubTab === 'history' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setProdSubTab('history')}>
            <History size={14} /> Production History ({productionHistory.length})
          </button>
        </div>
        <div className="toolbar-right">
          <button className="btn btn-outline btn-sm" onClick={loadData}><RefreshCw size={14} /></button>
        </div>
      </div>

      {prodSubTab === 'entry' ? (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Receive Produced Subcontract Products from Factory</h3>
          </div>

          <div className="form-row">
            <div className="form-group" style={{ flex: 2 }}>
              <label className="form-label">Select Active Subcontract Issue *</label>
              <select className="form-select" value={selectedProdIssueId} onChange={e => handleSelectProductionIssue(e.target.value)}>
                <option value="">-- Choose Subcontract Factory Issue (SC-ISS-...) --</option>
                {activeIssuesForProduction.map(iss => (
                  <option key={iss.id} value={iss.id}>
                    {iss.issue_id} — {iss.recipient_name} ({new Date(iss.issue_date).toLocaleDateString('en-GB')}) [{iss.status}]
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">Material Reconciliation Mode</label>
              <select
                className="form-select"
                value={entryMode}
                onChange={e => {
                  const m = e.target.value;
                  setEntryMode(m);
                  setProdRawRows(prev => prev.map(r => ({
                    ...r,
                    consumedQty: m === 'reconciliation' ? r.remaining : 0,
                    wastageQty: 0,
                    returnQty: 0,
                  })));
                }}
              >
                <option value="fractional">Partial / Batch Entry</option>
                <option value="reconciliation">Full Final Reconciliation</option>
              </select>
            </div>
          </div>

          {selectedProdIssue && (
            <>
              <h4 style={{ fontSize: 14, marginTop: 12, marginBottom: 8 }}>1. Produced Finished Subcontract Product(s) (Adds to Subcontract Stock)</h4>
              <div className="table-wrapper" style={{ marginBottom: 18 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SC Code</th>
                      <th>Target Product</th>
                      <th>Order / Style / Purchase</th>
                      <th className="text-right">Order Qty</th>
                      <th className="text-right">Current Stock</th>
                      <th style={{ width: 140 }}>Produced Qty *</th>
                      <th style={{ width: 120 }}>Wastage Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prodTargetRows.map((p, idx) => (
                      <tr key={p.id}>
                        <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{p.item_code}</td>
                        <td style={{ fontWeight: 600 }}>{p.name}</td>
                        <td style={{ fontSize: 12 }}>{[p.order_number, p.style_name, p.purchase_no].filter(Boolean).join(' / ') || '-'}</td>
                        <td className="text-right text-mono">{p.order_quantity || 0} {p.unit}</td>
                        <td className="text-right text-mono fw-bold" style={{ color: 'var(--success)' }}>{p.current_stock || 0} {p.unit}</td>
                        <td>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input text-right"
                            placeholder="0"
                            value={p.prodQty}
                            onChange={e => setProdTargetRows(prev => prev.map((row, i) => i === idx ? { ...row, prodQty: e.target.value } : row))}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className="form-input text-right"
                            value={p.wastQty}
                            onChange={e => setProdTargetRows(prev => prev.map((row, i) => i === idx ? { ...row, wastQty: e.target.value } : row))}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h4 style={{ fontSize: 14, marginBottom: 8 }}>2. Client Raw Material Consumption, Wastage & Return</h4>
              <div className="table-wrapper" style={{ marginBottom: 16 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SC Code</th>
                      <th>Issued Raw Material</th>
                      <th className="text-right">Remaining at Factory</th>
                      <th style={{ width: 130 }}>Consumed Qty</th>
                      <th style={{ width: 130 }}>Wastage Qty</th>
                      <th style={{ width: 140 }}>Return to Raw Stock</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prodRawRows.length === 0 ? (
                      <tr><td colSpan={6} className="text-center text-muted" style={{ padding: 16 }}>All raw materials on this issue have already been reconciled.</td></tr>
                    ) : prodRawRows.map((r, idx) => (
                      <tr key={r.id}>
                        <td className="text-mono">{r.item_code}</td>
                        <td style={{ fontWeight: 600 }}>{r.item_name}</td>
                        <td className="text-right text-mono fw-bold">{r.remaining} {r.unit}</td>
                        <td>
                          <input
                            type="number"
                            min="0"
                            max={r.remaining}
                            step="any"
                            className="form-input text-right"
                            value={r.consumedQty}
                            onChange={e => setProdRawRows(prev => prev.map((row, i) => i === idx ? { ...row, consumedQty: e.target.value } : row))}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            min="0"
                            max={r.remaining}
                            step="any"
                            className="form-input text-right"
                            value={r.wastageQty}
                            onChange={e => setProdRawRows(prev => prev.map((row, i) => i === idx ? { ...row, wastageQty: e.target.value } : row))}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            min="0"
                            max={r.remaining}
                            step="any"
                            className="form-input text-right"
                            value={r.returnQty}
                            onChange={e => setProdRawRows(prev => prev.map((row, i) => i === idx ? { ...row, returnQty: e.target.value } : row))}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="form-group">
                <label className="form-label">Production Batch Remarks</label>
                <input className="form-input" value={prodRemarks} onChange={e => setProdRemarks(e.target.value)} placeholder="Batch / shift / quality notes..." />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button className="btn btn-primary" onClick={handleLogProduction} disabled={submittingProd}>
                  <CheckCircle2 size={15} /> {submittingProd ? 'Logging Production...' : 'Confirm & Add Produced Stock'}
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Batch / Issue</th>
                <th>Factory</th>
                <th>Produced Item</th>
                <th>Order / Style / Purchase</th>
                <th className="text-right">Produced Qty</th>
                <th className="text-right">Wastage</th>
                {isAdmin && <th className="text-right">Action</th>}
              </tr>
            </thead>
            <tbody>
              {productionHistory.length === 0 ? (
                <tr><td colSpan={isAdmin ? 8 : 7} className="text-center text-muted" style={{ padding: 28 }}>No Subcontract production batches logged yet.</td></tr>
              ) : productionHistory.map(pr => (
                <tr key={pr.id}>
                  <td style={{ fontSize: 12 }}>{pr.created_at ? new Date(pr.created_at).toLocaleDateString('en-GB') : '-'}</td>
                  <td className="text-mono">
                    <div className="fw-bold">PRD-{pr.id}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{pr.issue_id}</div>
                  </td>
                  <td>{pr.recipient_name || '-'}</td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{pr.product_name}</div>
                    <div className="text-mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{pr.product_code}</div>
                  </td>
                  <td style={{ fontSize: 12 }}>{[pr.order_number, pr.style_name, pr.purchase_no].filter(Boolean).join(' / ') || '-'}</td>
                  <td className="text-right text-mono fw-bold" style={{ color: 'var(--success)' }}>{pr.production_quantity} {pr.unit}</td>
                  <td className="text-right text-mono">{pr.wastage_quantity || 0}</td>
                  {isAdmin && (
                    <td className="text-right">
                      <button
                        className="btn btn-ghost btn-icon btn-sm"
                        title="Delete Production Entry"
                        onClick={async () => {
                          const ok = await showConfirm({
                            title: 'Delete Production Batch',
                            message: `Delete production batch PRD-${pr.id} and reverse stock?`,
                            type: 'danger',
                            confirmText: 'Delete',
                          });
                          if (!ok) return;
                          const res = await window.kadal.production.delete(pr.id);
                          if (res?.success) {
                            addToast('success', 'Production batch deleted');
                            await loadData();
                            if (onDataChanged) onDataChanged();
                          } else addToast('error', res?.error || 'Failed to delete');
                        }}
                      >
                        <Trash2 size={14} color="var(--danger)" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
