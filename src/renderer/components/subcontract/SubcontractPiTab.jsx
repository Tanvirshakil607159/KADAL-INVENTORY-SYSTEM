import React, { useState, useEffect, useCallback, useMemo } from 'react';
import useStore from '../../store/useStore';
import { numberToCurrencyWords } from '../../utils/numberToWords';
import ProformaInvoicePrintView from '../finance/ProformaInvoicePrintView';
import PiEditModal from '../finance/PiEditModal';
import { formatPoStyle } from '../finance/piApprovalUtils';
import { stripColorFromDescription } from '../../../shared/pi-item-sync.mjs';
import {
  hasLeadingOrTrailingSpace,
  findLeadingTrailingSpaceFields,
  formatLeadingTrailingSpaceWarning,
  describeSpacePosition,
} from '../../../shared/order-style-purchase-validation.mjs';
import {
  Plus, Trash2, Eye, Download, Edit3, RefreshCw, Search, FileText, ArrowRight, Layers
} from 'lucide-react';
import { todayLocal } from '../../utils/localDate';

export default function SubcontractPiTab({ onDataChanged, onJumpToStage }) {
  const { addToast, showConfirm, user } = useStore();
  const [subTab, setSubTab] = useState('list'); // 'list' | 'create'
  const [pis, setPis] = useState([]);
  const [subcontractItems, setSubcontractItems] = useState([]);
  const [recipients, setRecipients] = useState([]);
  const [buyers, setBuyers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  // Print Preview & Edit Modal
  const [previewPi, setPreviewPi] = useState(null);
  const [editPi, setEditPi] = useState(null);

  // Create PI Form
  const [selectedRecipientId, setSelectedRecipientId] = useState('');
  const [applicantName, setApplicantName] = useState('K.A. DESIGN WEAR LTD.');
  const [applicantAddress, setApplicantAddress] = useState('308/1 Tilargati, Tongi, Gazipur-1712, Bangladesh.');
  const [beneficiaryName, setBeneficiaryName] = useState('K.A. DESIGN ACCESSORIES LTD.');
  const [beneficiaryAddress, setBeneficiaryAddress] = useState('356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH');
  const [beneficiaryBin, setBeneficiaryBin] = useState('009212306-1201');
  const [bankDetails, setBankDetails] = useState(
    'UNITED COMMERCIAL BANK PLC.\nTONGI BRANCH\n18, S.K. MANNAN TOWER, CHERAG ALI\nGAZIPUR-1712, BANGLADESH\nSWIFT CODE: UCBLBDDHTNG'
  );
  const [piNumber, setPiNumber] = useState('');
  const [piDate, setPiDate] = useState(() => todayLocal());
  const [purchaseNumber, setPurchaseNumber] = useState('');
  const [buyer, setBuyer] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [currencySymbol, setCurrencySymbol] = useState('$');
  const [netWeight, setNetWeight] = useState('250 KGS');
  const [grossWeight, setGrossWeight] = useState('260 KGS');
  const [termsConditions, setTermsConditions] = useState('SUBCONTRACT SERVICE — CASH ON DELIVERY / AS PER AGREEMENT.');
  const [piItems, setPiItems] = useState([]);
  const [quickOrderFilter, setQuickOrderFilter] = useState('');
  const [quickItemSelectId, setQuickItemSelectId] = useState('');
  const [savingPi, setSavingPi] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [piRes, itRes, recRes, buyRes] = await Promise.all([
        window.kadal.finance.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.items.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.recipients.getAll().catch(() => ({ success: false })),
        window.kadal.buyers.getAll().catch(() => ({ success: false })),
      ]);
      if (piRes?.success) setPis(piRes.data || []);
      if (itRes?.success) setSubcontractItems(itRes.data || []);
      if (recRes?.success) setRecipients(recRes.data || []);
      if (buyRes?.success) setBuyers(buyRes.data || []);
    } catch (e) {
      addToast('error', 'Failed to load Subcontract PIs');
    }
    setLoading(false);
  }, [addToast]);

  useEffect(() => { loadData(); }, [loadData]);

  const generatePiNo = useCallback(async (appName) => {
    try {
      const res = await window.kadal.finance.getNextNumber(appName || applicantName, { subcontract: true });
      const val = res?.success ? res.data : (typeof res === 'string' ? res : '');
      if (val) setPiNumber(val);
    } catch (e) {}
  }, [applicantName]);

  useEffect(() => {
    if (subTab === 'create' && !piNumber) {
      generatePiNo(applicantName);
    }
  }, [subTab, piNumber, applicantName, generatePiNo]);

  const productItems = useMemo(() => {
    const prods = subcontractItems.filter(i => i.subcontract_role === 'PRODUCT');
    return prods.length > 0 ? prods : subcontractItems;
  }, [subcontractItems]);

  const distinctOrders = useMemo(() => {
    return [...new Set(productItems.map(i => i.order_number).filter(Boolean))].sort();
  }, [productItems]);

  const handleLoadOrderItems = () => {
    if (!quickOrderFilter) {
      addToast('info', 'Select an Order Number to load Subcontract items');
      return;
    }
    const matching = productItems.filter(i => i.order_number === quickOrderFilter);
    if (matching.length === 0) {
      addToast('warning', 'No Subcontract target products found for that Order Number');
      return;
    }
    const existingIds = new Set(piItems.map(it => it.itemId).filter(Boolean));
    const toAdd = matching.filter(m => !existingIds.has(m.id)).map((it, idx) => {
      const qty = Number(it.order_quantity) || Number(it.current_stock) || 1000;
      const rate = Number(it.unit_price) || 0;
      const purch = String(it.purchase_no || purchaseNumber || '').trim();
      return {
        uid: `sc-pi-${it.id}-${Date.now()}-${idx}`,
        itemId: it.id,
        itemCode: it.item_code || '',
        itemDescription: stripColorFromDescription(it.name || ''),
        purchaseNo: purch,
        poStyleNo: String(formatPoStyle(it) || '').trim(),
        quantity: qty,
        unit: (it.unit || 'PCS').toUpperCase(),
        unitPrice: rate,
        totalAmount: Number((qty * rate).toFixed(2)),
      };
    });
    if (toAdd.length === 0) {
      addToast('info', 'All items from this Order are already in the PI');
      return;
    }
    if (!purchaseNumber && matching[0]?.purchase_no) setPurchaseNumber(String(matching[0].purchase_no).trim());
    if (!buyer && matching[0]?.buyer_name) setBuyer(matching[0].buyer_name);
    setPiItems(prev => [...prev, ...toAdd].map((row, idx) => ({ ...row, slNo: idx + 1 })));
    addToast('success', `Added ${toAdd.length} Subcontract item(s) from Order ${quickOrderFilter}`);
  };

  const handleAddSingleSubcontractItem = (itemIdStr) => {
    setQuickItemSelectId('');
    const id = Number(itemIdStr);
    if (!id) return;
    const it = subcontractItems.find(x => Number(x.id) === id);
    if (!it) return;
    if (piItems.some(row => Number(row.itemId) === id)) {
      addToast('info', 'Item is already added to this PI');
      return;
    }
    const qty = Number(it.order_quantity) || Number(it.current_stock) || 1000;
    const rate = Number(it.unit_price) || 0;
    const purch = String(it.purchase_no || purchaseNumber || '').trim();
    if (!purchaseNumber && purch) setPurchaseNumber(purch);
    if (!buyer && it.buyer_name) setBuyer(it.buyer_name);
    setPiItems(prev => [
      ...prev,
      {
        uid: `sc-pi-${it.id}-${Date.now()}`,
        slNo: prev.length + 1,
        itemId: it.id,
        itemCode: it.item_code || '',
        itemDescription: stripColorFromDescription(it.name || ''),
        purchaseNo: purch,
        poStyleNo: String(formatPoStyle(it) || '').trim(),
        quantity: qty,
        unit: (it.unit || 'PCS').toUpperCase(),
        unitPrice: rate,
        totalAmount: Number((qty * rate).toFixed(2)),
      }
    ]);
  };

  const updateLine = (idx, field, val) => {
    setPiItems(prev => prev.map((row, i) => {
      if (i !== idx) return row;
      const next = { ...row, [field]: val };
      if (field === 'quantity' || field === 'unitPrice') {
        const q = field === 'quantity' ? Number(val) || 0 : Number(row.quantity) || 0;
        const p = field === 'unitPrice' ? Number(val) || 0 : Number(row.unitPrice) || 0;
        next.totalAmount = Number((q * p).toFixed(2));
      }
      return next;
    }));
  };

  const removeLine = (idx) => {
    setPiItems(prev => prev.filter((_, i) => i !== idx).map((r, i) => ({ ...r, slNo: i + 1 })));
  };

  const totalQuantity = useMemo(() => piItems.reduce((s, r) => s + (Number(r.quantity) || 0), 0), [piItems]);
  const totalAmount = useMemo(() => Number(piItems.reduce((s, r) => s + (Number(r.totalAmount) || 0), 0).toFixed(2)), [piItems]);
  const amountInWords = useMemo(() => {
    if (!totalAmount || totalAmount <= 0) return 'ZERO ONLY';
    return `IN WORDS: ${numberToCurrencyWords(totalAmount, currency)}`;
  }, [totalAmount, currency]);

  const warnSpacePopup = (offending) => {
    if (!offending || offending.length === 0) return;
    if (useStore.getState().confirmDialog) return;
    showConfirm({
      title: 'Extra Space Detected',
      message: formatLeadingTrailingSpaceWarning(offending),
      type: 'warning',
      confirmText: 'OK, I Will Correct It',
      hideCancel: true,
    });
  };

  const handleSavePi = async () => {
    if (!applicantName.trim()) { addToast('error', 'Client / Applicant Name is required'); return; }
    if (!piNumber.trim()) { addToast('error', 'PI Number is required'); return; }
    if (piItems.length === 0) { addToast('error', 'Add at least one Subcontract item to the PI'); return; }

    const checks = [{ key: 'purchaseNumber', label: 'Purchase Number', value: purchaseNumber }];
    piItems.forEach((it, idx) => {
      checks.push({ key: `purchaseNo_${idx}`, label: `Row #${idx + 1} Purchase No`, value: it.purchaseNo });
      checks.push({ key: `poStyleNo_${idx}`, label: `Row #${idx + 1} Order & Style No`, value: it.poStyleNo });
    });
    const offending = findLeadingTrailingSpaceFields(checks);
    if (offending.length > 0) {
      warnSpacePopup(offending);
      return;
    }

    setSavingPi(true);
    try {
      const pNum = purchaseNumber.trim();
      const payload = {
        isSubcontract: true,
        piNumber: piNumber.trim(),
        purchaseNumber: pNum || null,
        purchaseNo: pNum || null,
        piDate: piDate || new Date().toISOString(),
        recipientId: selectedRecipientId || null,
        applicantName: applicantName.trim(),
        applicantAddress: applicantAddress.trim() || null,
        beneficiaryName,
        beneficiaryAddress,
        beneficiaryBin: (beneficiaryBin || '009212306-1201').trim(),
        bankDetails,
        buyer: buyer.trim() || null,
        currency,
        currencySymbol,
        totalQuantity,
        totalAmount,
        amountInWords,
        netWeight,
        grossWeight,
        termsConditions,
        status: 'APPROVED',
        notes: pNum ? `Purchase No: ${pNum}` : null,
        items: piItems.map(it => {
          const itemPurch = (it.purchaseNo || pNum || '').trim();
          const poStyle = (it.poStyleNo || '').trim() || '-';
          let combinedPoStyle = poStyle;
          if (itemPurch && !combinedPoStyle.toLowerCase().includes('purchase')) {
            combinedPoStyle = combinedPoStyle !== '-' ? `${combinedPoStyle} / Purchase No: ${itemPurch}` : `Purchase No: ${itemPurch}`;
          }
          return {
            itemId: it.itemId || null,
            itemDescription: stripColorFromDescription(it.itemDescription || 'Subcontract Item'),
            purchaseNo: itemPurch,
            purchase_no: itemPurch,
            poStyleNo: combinedPoStyle,
            quantity: Number(it.quantity) || 0,
            unit: (it.unit || 'PCS').toUpperCase(),
            unitPrice: Number(it.unitPrice) || 0,
            totalAmount: Number(it.totalAmount) || 0,
          };
        }),
      };

      const res = await window.kadal.finance.create(payload);
      if (res?.success) {
        const pending = Boolean(res.pendingApproval || res.data?.pendingApproval);
        const createdNo = res.piNumber || res.data?.piNumber || piNumber;
        addToast('success', pending ? `Subcontract PI ${createdNo} submitted for Admin approval!` : `Subcontract PI ${createdNo} created!`);
        setPiItems([]);
        setPiNumber('');
        setPurchaseNumber('');
        setSubTab('list');
        await loadData();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || 'Failed to create Subcontract PI');
      }
    } catch (err) {
      addToast('error', err.message || 'Error creating Subcontract PI');
    }
    setSavingPi(false);
  };

  const handleDeletePi = async (pi) => {
    if (pi.status === 'BILLED') {
      addToast('warning', 'Billed Subcontract PIs cannot be deleted.');
      return;
    }
    const ok = await showConfirm({
      title: 'Delete Subcontract PI',
      message: `Delete Subcontract Proforma Invoice "${pi.pi_number}"?`,
      type: 'danger',
      confirmText: 'Delete PI',
    });
    if (!ok) return;
    const res = await window.kadal.finance.delete(pi.id);
    if (res?.success) {
      addToast('success', 'Subcontract PI deleted');
      await loadData();
      if (onDataChanged) onDataChanged();
    } else {
      addToast('error', res?.error || 'Failed to delete PI');
    }
  };

  const filteredPis = useMemo(() => {
    if (!search.trim()) return pis;
    const q = search.trim().toLowerCase();
    return pis.filter(p =>
      (p.pi_number || '').toLowerCase().includes(q) ||
      (p.applicant_name || '').toLowerCase().includes(q) ||
      (p.buyer || '').toLowerCase().includes(q) ||
      (p.purchase_no || '').toLowerCase().includes(q)
    );
  }, [pis, search]);

  if (previewPi) {
    return (
      <ProformaInvoicePrintView
        pi={previewPi}
        mode="pi"
        onBack={() => setPreviewPi(null)}
        onExportPdf={async (customData) => {
          try {
            await window.kadal.finance.exportPdf({ ...previewPi, ...(customData || {}) });
            addToast('success', 'Subcontract PI PDF exported');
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
          <button className={`btn btn-sm ${subTab === 'list' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setSubTab('list')}>
            <FileText size={14} /> Subcontract PIs ({pis.length})
          </button>
          <button className={`btn btn-sm ${subTab === 'create' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setSubTab('create')}>
            <Plus size={14} /> + Create Subcontract PI
          </button>
        </div>
        {subTab === 'list' && (
          <div className="toolbar-right" style={{ display: 'flex', gap: 8 }}>
            <div className="search-bar" style={{ minWidth: 250 }}>
              <Search size={15} />
              <input className="form-input" placeholder="Search SC PI No, Client, Buyer..." value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <button className="btn btn-outline btn-sm" onClick={loadData}><RefreshCw size={14} /></button>
          </div>
        )}
      </div>

      {subTab === 'list' ? (
        loading ? (
          <div className="loading"><div className="spinner"></div></div>
        ) : filteredPis.length === 0 ? (
          <div className="empty-state">
            <FileText size={46} strokeWidth={1.2} />
            <h3>No Subcontract Proforma Invoices Yet</h3>
            <p>Create a Subcontract PI for your Subcontract Target Products before or alongside issuing raw materials to production.</p>
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>PI Number</th>
                  <th>Date</th>
                  <th>Client / Applicant</th>
                  <th>Buyer & Purchase No</th>
                  <th className="text-right">Order Qty</th>
                  <th>Dispatched / Recipient Received</th>
                  <th className="text-right">Amount</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPis.map(pi => {
                  const pct = Number(pi.fulfillment_pct || 0);
                  return (
                    <tr key={pi.id}>
                      <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{pi.pi_number}</td>
                      <td style={{ fontSize: 12 }}>{pi.pi_date ? new Date(pi.pi_date).toLocaleDateString('en-GB') : '-'}</td>
                      <td style={{ fontWeight: 600 }}>{pi.applicant_name}</td>
                      <td style={{ fontSize: 12 }}>
                        <div>{pi.buyer || '-'}</div>
                        {pi.purchase_no && <div className="text-muted">PO: {pi.purchase_no}</div>}
                      </td>
                      <td className="text-right text-mono">{Number(pi.total_quantity || 0).toLocaleString()}</td>
                      <td style={{ minWidth: 180 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 4 }}>
                          <span>Disp: {pi.dispatched_quantity || 0} | Recv: {pi.received_quantity || 0}</span>
                          <strong>{pct}%</strong>
                        </div>
                        <div style={{ height: 6, background: 'var(--bg-tertiary)', borderRadius: 4, overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: pct >= 100 ? 'var(--success)' : 'var(--accent)' }} />
                        </div>
                      </td>
                      <td className="text-right text-mono fw-bold">
                        {pi.currency_symbol || '$'}{Number(pi.total_amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </td>
                      <td>
                        <span className={`badge ${pi.status === 'BILLED' ? 'badge-success' : pi.is_100_percent_received ? 'badge-info' : 'badge-warning'}`}>
                          {pi.status}
                        </span>
                      </td>
                      <td className="text-right">
                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          <button className="btn btn-ghost btn-icon btn-sm" title="Preview & Print PI" onClick={() => setPreviewPi(pi)}>
                            <Eye size={14} />
                          </button>
                          <button
                            className="btn btn-ghost btn-icon btn-sm"
                            title="Export PI PDF"
                            onClick={async () => {
                              try {
                                await window.kadal.finance.exportPdf(pi.id);
                                addToast('success', 'PI PDF exported');
                              } catch (e) { addToast('error', e.message); }
                            }}
                          >
                            <Download size={14} />
                          </button>
                          {pi.status !== 'BILLED' && !pi.bill_number && (
                            <button className="btn btn-ghost btn-icon btn-sm" title="Edit PI" onClick={() => setEditPi(pi)}>
                              <Edit3 size={14} />
                            </button>
                          )}
                          {onJumpToStage && pi.is_100_percent_received && pi.status !== 'BILLED' && (
                            <button className="btn btn-primary btn-xs" onClick={() => onJumpToStage('bill')} title="100% Received — Transfer to Bill">
                              Bill <ArrowRight size={11} />
                            </button>
                          )}
                          {pi.status !== 'BILLED' && (['Admin', 'Super Admin'].includes(user?.roleName || user?.role_name)) && (
                            <button className="btn btn-ghost btn-icon btn-sm" title="Delete PI" onClick={() => handleDeletePi(pi)}>
                              <Trash2 size={14} color="var(--danger)" />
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
        )
      ) : (
        <div className="card">
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 className="card-title">Create Subcontract Proforma Invoice</h3>
            <span className="badge badge-info text-mono">{piNumber || 'SC/...'}</span>
          </div>

          <div className="form-row">
            <div className="form-group" style={{ flex: 1.4 }}>
              <label className="form-label">Select Managed Client / Recipient</label>
              <select
                className="form-select"
                value={selectedRecipientId}
                onChange={async (e) => {
                  const rid = e.target.value;
                  setSelectedRecipientId(rid);
                  const rec = recipients.find(r => String(r.id) === String(rid));
                  if (rec) {
                    setApplicantName(rec.name);
                    setApplicantAddress(rec.receiver_address || '');
                    await generatePiNo(rec.name);
                  }
                }}
              >
                <option value="">-- Custom / Manual Client --</option>
                {recipients.map(r => <option key={r.id} value={r.id}>{r.name} ({r.type})</option>)}
              </select>
            </div>
            <div className="form-group" style={{ flex: 1.4 }}>
              <label className="form-label">Client / Applicant Name *</label>
              <input
                className="form-input"
                value={applicantName}
                onChange={e => setApplicantName(e.target.value)}
                onBlur={() => generatePiNo(applicantName)}
              />
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">PI Number *</label>
              <input className="form-input text-mono" value={piNumber} onChange={e => setPiNumber(e.target.value)} />
            </div>
            <div className="form-group" style={{ maxWidth: 160 }}>
              <label className="form-label">PI Date</label>
              <input type="date" className="form-input" value={piDate} onChange={e => setPiDate(e.target.value)} />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group" style={{ flex: 1.5 }}>
              <label className="form-label">Client Address</label>
              <input className="form-input" value={applicantAddress} onChange={e => setApplicantAddress(e.target.value)} />
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">Buyer</label>
              <input className="form-input" list="sc-pi-buyers" value={buyer} onChange={e => setBuyer(e.target.value)} placeholder="Select or type buyer..." />
              <datalist id="sc-pi-buyers">
                {buyers.map(b => <option key={b.id} value={b.name} />)}
              </datalist>
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">Purchase Number</label>
              <input
                className={`form-input ${hasLeadingOrTrailingSpace(purchaseNumber) ? 'error' : ''}`}
                value={purchaseNumber}
                onChange={e => setPurchaseNumber(e.target.value)}
                onBlur={e => {
                  if (hasLeadingOrTrailingSpace(e.target.value)) {
                    warnSpacePopup([{ key: 'purchaseNumber', label: 'Purchase Number', value: e.target.value, position: describeSpacePosition(e.target.value) }]);
                  }
                }}
                placeholder="No space before/after"
              />
            </div>
            <div className="form-group" style={{ maxWidth: 120 }}>
              <label className="form-label">Currency</label>
              <select
                className="form-select"
                value={currency}
                onChange={e => {
                  const c = e.target.value;
                  setCurrency(c);
                  setCurrencySymbol(c === 'USD' ? '$' : c === 'BDT' ? '৳' : '€');
                }}
              >
                <option value="USD">USD ($)</option>
                <option value="BDT">BDT (৳)</option>
                <option value="EUR">EUR (€)</option>
              </select>
            </div>
          </div>

          {/* Quick Loader for Subcontract Target Products */}
          <div style={{ padding: 14, background: 'var(--bg-tertiary)', borderRadius: 8, marginBottom: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <label className="form-label" style={{ marginBottom: 4 }}><Layers size={13} /> Load All Subcontract Products by Order No</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select className="form-select" value={quickOrderFilter} onChange={e => setQuickOrderFilter(e.target.value)}>
                  <option value="">-- Select Subcontract Order No --</option>
                  {distinctOrders.map((o, i) => <option key={i} value={o}>{o}</option>)}
                </select>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleLoadOrderItems}>Load Order</button>
              </div>
            </div>
            <div style={{ flex: 1.4, minWidth: 260 }}>
              <label className="form-label" style={{ marginBottom: 4 }}>Or Pick Single Subcontract Item</label>
              <select className="form-select" value={quickItemSelectId} onChange={e => handleAddSingleSubcontractItem(e.target.value)}>
                <option value="">-- Choose Subcontract Target Product --</option>
                {productItems.map(it => (
                  <option key={it.id} value={it.id}>
                    [{it.item_code}] {it.name} {it.order_number ? `| Ord: ${it.order_number}` : ''} {it.style_name ? `| Style: ${it.style_name}` : ''} ({currencySymbol}{it.unit_price || 0})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 42 }}>#</th>
                  <th>Code</th>
                  <th>Item Description</th>
                  <th>Purchase No</th>
                  <th>Order & Style No</th>
                  <th style={{ width: 100 }}>Qty</th>
                  <th style={{ width: 85 }}>Unit</th>
                  <th style={{ width: 110 }}>Rate ({currencySymbol})</th>
                  <th className="text-right" style={{ width: 120 }}>Amount</th>
                  <th style={{ width: 44 }}></th>
                </tr>
              </thead>
              <tbody>
                {piItems.length === 0 ? (
                  <tr><td colSpan={10} className="text-center text-muted" style={{ padding: 24 }}>Select Subcontract Target Products above to build the Proforma Invoice.</td></tr>
                ) : piItems.map((it, idx) => (
                  <tr key={it.uid || idx}>
                    <td>{idx + 1}</td>
                    <td className="text-mono" style={{ fontSize: 12 }}>{it.itemCode || '-'}</td>
                    <td>
                      <input className="form-input" value={it.itemDescription} onChange={e => updateLine(idx, 'itemDescription', e.target.value)} />
                    </td>
                    <td>
                      <input
                        className={`form-input ${hasLeadingOrTrailingSpace(it.purchaseNo) ? 'error' : ''}`}
                        value={it.purchaseNo}
                        onChange={e => updateLine(idx, 'purchaseNo', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        className={`form-input ${hasLeadingOrTrailingSpace(it.poStyleNo) ? 'error' : ''}`}
                        value={it.poStyleNo}
                        onChange={e => updateLine(idx, 'poStyleNo', e.target.value)}
                      />
                    </td>
                    <td>
                      <input type="number" min="0" step="any" className="form-input text-right" value={it.quantity} onChange={e => updateLine(idx, 'quantity', e.target.value)} />
                    </td>
                    <td>
                      <input className="form-input" value={it.unit} onChange={e => updateLine(idx, 'unit', e.target.value)} />
                    </td>
                    <td>
                      <input type="number" min="0" step="any" className="form-input text-right" value={it.unitPrice} onChange={e => updateLine(idx, 'unitPrice', e.target.value)} />
                    </td>
                    <td className="text-right text-mono fw-bold">{currencySymbol}{Number(it.totalAmount || 0).toFixed(2)}</td>
                    <td>
                      <button className="btn btn-ghost btn-icon btn-sm" onClick={() => removeLine(idx)}><Trash2 size={14} color="var(--danger)" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              <div><strong>Total Qty:</strong> {totalQuantity.toLocaleString()} | <strong>Total Amount:</strong> {currencySymbol}{totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
              <div>{amountInWords}</div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-outline" onClick={() => setSubTab('list')}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSavePi} disabled={savingPi || piItems.length === 0}>
                {savingPi ? 'Saving...' : 'Save Subcontract PI'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editPi && (
        <PiEditModal
          pi={editPi}
          onClose={() => setEditPi(null)}
          onSaved={async () => {
            setEditPi(null);
            await loadData();
            if (onDataChanged) onDataChanged();
          }}
        />
      )}
    </div>
  );
}
