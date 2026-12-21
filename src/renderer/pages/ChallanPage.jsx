import React, { useState, useEffect, useCallback } from 'react';
import useStore from '../store/useStore';
import { Plus, Search, Trash2, FileText, ArrowLeft, Package, Clock, X, AlertCircle, FileCheck, Layers, Printer, Move, RotateCcw } from 'lucide-react';

const DEFAULT_CHALLAN_COL_WIDTHS = {
  sl: 30,
  item: 140,
  code: 70,
  variant: 85,
  buyer: 75,
  order: 75,
  orderQty: 60,
  qty: 55,
  balance: 60,
  unit: 45
};

export default function ChallanPage({ subcontract = false, onCreated }) {
  const { 
    addToast, setPage, openModal, 
    challanForm: storeChallanForm, setChallanForm: setStoreChallanForm, 
    challanItems: storeChallanItems, setChallanItems: setStoreChallanItems, 
    clearChallan: clearStoreChallan, user, showConfirm
  } = useStore();

  const [scChallanForm, setScChallanForm] = useState({ receiverId: '', receiverName: '', receiverContact: '', receiverAddress: '', truckNumber: '', notes: '' });
  const [scChallanItems, setScChallanItems] = useState([]);
  const challanForm = subcontract ? scChallanForm : storeChallanForm;
  const setChallanForm = subcontract ? setScChallanForm : setStoreChallanForm;
  const challanItems = subcontract ? scChallanItems : storeChallanItems;
  const setChallanItems = subcontract ? setScChallanItems : setStoreChallanItems;
  const clearChallan = useCallback(() => {
    if (subcontract) {
      setScChallanForm({ receiverId: '', receiverName: '', receiverContact: '', receiverAddress: '', truckNumber: '', notes: '' });
      setScChallanItems([]);
    } else {
      clearStoreChallan();
    }
  }, [subcontract, clearStoreChallan]);

  const isAdmin = ['Super Admin', 'Admin'].includes(user?.roleName || user?.role_name);
  const canEditChallan = isAdmin || (subcontract ? (user?.permissions?.subcontract === 'rw' || user?.permissions?.challan === 'rw') : user?.permissions?.challan === 'rw');
  
  const [items, setItems] = useState([]);
  const [distinctValues, setDistinctValues] = useState({ styles: [], orders: [], purchases: [] });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  const [settings, setSettings] = useState({});
  const [recipients, setRecipients] = useState([]);
  const [lockedItemIds, setLockedItemIds] = useState(new Set());
  const [challanNumber, setChallanNumber] = useState('...');
  const [addressSuggestions, setAddressSuggestions] = useState([]);
  const [contactSuggestions, setContactSuggestions] = useState([]);
  const [truckSuggestions, setTruckSuggestions] = useState([]);
  const [availablePis, setAvailablePis] = useState([]);
  const [selectedPiId, setSelectedPiId] = useState(challanForm?.piId || '');
  const [truckError, setTruckError] = useState('');

  // Preview Column & Row Resizing State
  const [challanColWidths, setChallanColWidths] = useState({ ...DEFAULT_CHALLAN_COL_WIDTHS });
  const [challanRowHeights, setChallanRowHeights] = useState({});
  const [challanPaddingY, setChallanPaddingY] = useState(6);

  const handleChallanColMouseDown = (colKey, e) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = challanColWidths[colKey] || DEFAULT_CHALLAN_COL_WIDTHS[colKey] || 50;

    const onMouseMove = (moveEvent) => {
      moveEvent.preventDefault();
      const diff = moveEvent.clientX - startX;
      const minW = colKey === 'sl' ? 24 : 35;
      const newWidth = Math.max(minW, Math.round(startWidth + diff));
      setChallanColWidths(prev => ({ ...prev, [colKey]: newWidth }));
    };

    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  const handleChallanRowMouseDown = (rowKey, e) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const trElem = e.currentTarget.closest('tr');
    const startHeight = trElem ? trElem.getBoundingClientRect().height : (challanRowHeights[rowKey] || 26);

    const onMouseMove = (moveEvent) => {
      moveEvent.preventDefault();
      const diff = moveEvent.clientY - startY;
      const newHeight = Math.max(20, Math.round(startHeight + diff));
      setChallanRowHeights(prev => ({ ...prev, [rowKey]: newHeight }));
    };

    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  const handleResetChallanSizes = () => {
    setChallanColWidths({ ...DEFAULT_CHALLAN_COL_WIDTHS });
    setChallanRowHeights({});
    setChallanPaddingY(6);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      // Parallelize all fetches for maximum speed while maintaining individual resilience
      const scopeArg = subcontract ? { subcontract: true } : {};
      const [
        itemsRes, dvRes, settingsRes, numberRes, recipientsRes, approvalsRes, addrRes, contRes, truckRes, pisRes
      ] = await Promise.all([
        window.kadal.items.getAll(scopeArg).catch(e => ({ success: false, error: e })),
        window.kadal.items.getDistinctValues(scopeArg).catch(e => ({ success: false, error: e })),
        window.kadal.settings.getAll().catch(e => ({ success: false, error: e })),
        window.kadal.challans.getNextNumber(scopeArg).catch(e => ({ success: false, error: e })),
        window.kadal.recipients.getAll().catch(e => ({ success: false, error: e })),
        window.kadal.approvals.getAll({ status: 'PENDING' }).catch(e => ({ success: false, error: e })),
        window.kadal.challans.getFieldSuggestions('receiverAddress').catch(e => ({ success: false, error: e })),
        window.kadal.challans.getFieldSuggestions('receiverContact').catch(e => ({ success: false, error: e })),
        window.kadal.challans.getFieldSuggestions('truckNumber').catch(e => ({ success: false, error: e })),
        window.kadal.finance?.getAll({ type: 'pi', ...scopeArg }).catch(e => ({ success: false, error: e }))
      ]);

      if (itemsRes?.success) setItems(itemsRes.data || []);
      if (dvRes?.success) setDistinctValues(dvRes.data || { styles: [], orders: [], purchases: [] });
      if (settingsRes?.success) setSettings(settingsRes.data || {});
      if (numberRes?.success) setChallanNumber(numberRes.data || '...');
      if (recipientsRes?.success) setRecipients(recipientsRes.data || []);
      if (addrRes?.success) setAddressSuggestions(addrRes.data || []);
      if (contRes?.success) setContactSuggestions(contRes.data || []);
      if (truckRes?.success) setTruckSuggestions(truckRes.data || []);

      if (pisRes?.success || Array.isArray(pisRes)) {
        const rawPis = pisRes?.data || pisRes || [];
        const activePis = rawPis.filter(p => p.status !== 'BILLED' && p.status !== 'CANCELLED');
        setAvailablePis(activePis);
      }

      if (approvalsRes?.success && Array.isArray(approvalsRes.data)) {
        const locked = new Set();
        approvalsRes.data.filter(r => r.type === 'CREATE_CHALLAN').forEach(r => {
          r.data?.items?.forEach(it => {
            if (it.itemId) locked.add(it.itemId);
          });
        });
        setLockedItemIds(locked);
      }
    } catch (e) { 
      addToast('error', 'Failed to load some page data'); 
      console.error("General loadData error:", e);
    }
    setLoading(false);
  }, [addToast]);

  useEffect(() => { loadData(); }, [loadData]);

  const updateItemQty = (idx, qty) => {
    const newItems = (challanItems || []).map((it, i) => i === idx ? { ...it, quantity: Number(qty) } : it);
    setChallanItems(newItems);
  };

  const removeItem = (idx) => {
    setChallanItems((challanItems || []).filter((_, i) => i !== idx));
  };

  const selectedPi = availablePis.find(p => p.id === Number(selectedPiId));

  // Multi-PI Policy: Map EVERY item in challan to its actual owner PI line (piItemId + piNumber),
  // allowing items from multiple PIs on one Challan while reconciling each strictly against its own PI.
  useEffect(() => {
    if (!challanItems || challanItems.length === 0 || !availablePis || availablePis.length === 0) return;

    let firstMatchingPi = null;
    let firstMatchedItemName = '';
    let needsUpdate = false;

    const updatedItems = challanItems.map(ci => {
      const itId = Number(ci.itemId || ci.id);
      if (!itId) return ci;

      // Prefer currently selected PI if this item belongs to it; otherwise find its real owner PI
      let ownerPi = selectedPi && (selectedPi.items || []).some(piIt => Number(piIt.itemId || piIt.item_id) === itId)
        ? selectedPi
        : availablePis.find(pi => (pi.items || []).some(piIt => Number(piIt.itemId || piIt.item_id) === itId));

      if (ownerPi) {
        if (!firstMatchingPi) {
          firstMatchingPi = ownerPi;
          firstMatchedItemName = ci.itemName || 'Item';
        }
        const matchedPiIt = (ownerPi.items || []).find(piIt => Number(piIt.itemId || piIt.item_id) === itId);
        if (matchedPiIt && (ci.piItemId !== matchedPiIt.id || ci.piNumber !== ownerPi.pi_number)) {
          needsUpdate = true;
          return {
            ...ci,
            piItemId: matchedPiIt.id,
            piId: ownerPi.id,
            piNumber: ownerPi.pi_number,
          };
        }
      } else if (ci.piItemId || ci.piNumber) {
        needsUpdate = true;
        return { ...ci, piItemId: null, piId: null, piNumber: null };
      }
      return ci;
    });

    if (firstMatchingPi && !selectedPiId) {
      setSelectedPiId(firstMatchingPi.id);
      setChallanForm(prev => ({
        ...prev,
        piId: firstMatchingPi.id,
        receiverId: prev.receiverId || firstMatchingPi.recipient_id || null,
        receiverName: prev.receiverName || firstMatchingPi.applicant_name || '',
        receiverAddress: prev.receiverAddress || firstMatchingPi.applicant_address || '',
        notes: prev.notes || `Against PI #${firstMatchingPi.pi_number}${firstMatchingPi.buyer ? ` (Buyer: ${firstMatchingPi.buyer})` : ''}`
      }));
      addToast('info', `Item "${firstMatchedItemName}" is in PI #${firstMatchingPi.pi_number}. Challan automatically linked!`);
    }

    if (needsUpdate) {
      setChallanItems(updatedItems);
    }
  }, [challanItems, availablePis, selectedPiId, selectedPi, addToast, setChallanForm, setChallanItems]);

  const distinctItemPiNumbers = Array.from(new Set([
    ...(selectedPi?.pi_number ? [selectedPi.pi_number] : []),
    ...(challanItems || []).map(ci => ci.piNumber).filter(Boolean),
  ]));

  const handlePiSelect = (piIdStr) => {
    const pId = piIdStr ? Number(piIdStr) : null;
    setSelectedPiId(pId || '');
    if (!pId) {
      setChallanForm(prev => ({ ...prev, piId: null }));
      return;
    }

    const pi = availablePis.find(p => p.id === pId);
    if (pi) {
      setChallanForm(prev => ({
        ...prev,
        piId: pi.id,
        receiverId: pi.recipient_id || prev.receiverId,
        receiverName: pi.applicant_name || prev.receiverName,
        receiverAddress: pi.applicant_address || prev.receiverAddress,
        notes: prev.notes || `Against PI #${pi.pi_number}${pi.buyer ? ` (Buyer: ${pi.buyer})` : ''}`
      }));
    }
  };

  const handleImportItemsFromPi = (pi) => {
    if (!pi || !pi.items || pi.items.length === 0) {
      addToast('info', 'No items found in selected PI');
      return;
    }

    const imported = [];
    let unmatchedCount = 0;

    pi.items.forEach(piIt => {
      let matched = null;
      if (piIt.itemId || piIt.item_id) {
        matched = items.find(i => i.id === (piIt.itemId || piIt.item_id));
      }
      if (!matched && piIt.itemDescription) {
        const desc = piIt.itemDescription.trim().toLowerCase();
        matched = items.find(i => (i.name || '').trim().toLowerCase() === desc);
      }
      if (!matched && piIt.poStyleNo && piIt.poStyleNo !== '-') {
        matched = items.find(i => (i.style_name || '').trim().toLowerCase() === piIt.poStyleNo.trim().toLowerCase());
      }

      if (matched) {
        imported.push({
          itemId: matched.id,
          itemName: matched.name,
          itemCode: matched.item_code || '',
          size: matched.size || '',
          color: matched.color || '',
          styleName: piIt.poStyleNo || matched.style_name || '',
          orderNumber: matched.order_number || '',
          buyerName: pi.buyer || matched.buyer_name || '',
          orderQuantity: Number(piIt.quantity) || 0,
          quantity: Math.min(Number(piIt.quantity) || 0, matched.current_stock || Number(piIt.quantity) || 0),
          unit: (piIt.unit || matched.unit || 'PCS').toUpperCase(),
          available: matched.current_stock || 0,
          piItemId: piIt.id,
          notes: `Ref PI #${pi.pi_number}`
        });
      } else {
        unmatchedCount++;
      }
    });

    if (imported.length > 0) {
      setChallanItems(imported);
      if (unmatchedCount > 0) {
        addToast('warning', `Imported ${imported.length} items. ${unmatchedCount} item(s) could not be matched directly to inventory products.`);
      } else {
        addToast('success', `Imported ${imported.length} item(s) from PI #${pi.pi_number}!`);
      }
    } else {
      addToast('warning', `Could not automatically match PI items to inventory products. Please add items via "Browse Inventory".`);
    }
  };

  const validateRequiredHeaderFields = () => {
    if (!challanForm?.receiverName?.trim()) {
      addToast('error', 'Receiver name is required');
      return false;
    }
    if (!challanForm?.truckNumber?.trim()) {
      setTruckError('Truck Number is required');
      addToast('error', 'Truck Number is required');
      return false;
    }
    setTruckError('');
    return true;
  };

  const handlePreview = () => {
    if (!validateRequiredHeaderFields()) return;
    if (!challanItems || challanItems.length === 0) {
      addToast('error', 'Add at least one item');
      return;
    }
    setPreview(true);
  };

  const handleSave = async () => {
    if (!validateRequiredHeaderFields()) return;
    if (!challanItems || challanItems.length === 0) { addToast('error', 'Add at least one item'); return; }
    for (const item of challanItems) {
      if (item.quantity <= 0) { addToast('error', `Invalid quantity for ${item.itemName}`); return; }
      if (item.quantity > item.available) { 
        addToast('error', `Insufficient stock for "${item.itemName}". Available: ${item.available}`); 
        return; 
      }
    }

    // Duplicate check: Same name and same size
    const seenItems = new Set();
    let hasDuplicate = false;
    for (const item of (challanItems || [])) {
      const namePart = String(item.itemName || '').trim().toLowerCase();
      const sizePart = String(item.size || '').trim().toLowerCase();
      const key = `${namePart}|${sizePart}`;
      if (seenItems.has(key)) {
        hasDuplicate = true;
        break;
      }
      seenItems.add(key);
    }

    if (hasDuplicate) {
      const confirmed = await showConfirm({
        title: 'Duplicate Items Detected',
        message: 'It seems items are duplicate please check before submit/approved. Do you want to proceed?',
        confirmText: 'Checked',
        cancelText: 'Cancel',
        type: 'warning'
      });
      if (!confirmed) return;
    }

    setSaving(true);
    try {
      const res = await window.kadal.challans.create({
        ...challanForm,
        isSubcontract: subcontract,
        truckNumber: challanForm.truckNumber.trim(),
        piId: selectedPiId || challanForm?.piId || null,
        items: challanItems.map(i => ({ 
          itemId: i.itemId, 
          name: i.itemName, 
          itemCode: i.itemCode,
          size: i.size,
          color: i.color,
          styleName: i.styleName,
          orderNumber: i.orderNumber,
          buyerName: i.buyerName,
          quantity: i.quantity, 
          unit: i.unit, 
          notes: i.notes,
          piItemId: i.piItemId || i.pi_item_id || null
        })),
      });
      if (res.success && res.data?.success) {
        setSelectedPiId('');
        if (res.data.pendingApproval) {
          addToast('success', 'Request submitted for Admin approval');
          clearChallan();
          if (subcontract) {
            await loadData();
            onCreated?.(res.data);
          } else {
            setPage('dashboard');
          }
        } else {
          addToast('success', `Challan ${res.data.challanNumber} created!`);
          try { await window.kadal.challans.exportPdf(res.data.id); } catch (e) {}
          clearChallan();
          if (subcontract) {
            await loadData();
            onCreated?.(res.data);
          } else {
            setPage('challan-history');
          }
        }
      } else { addToast('error', res.data?.error || res.error || 'Failed'); }
    } catch (e) { addToast('error', e.message); }
    setSaving(false);
  };

  const deleteSuggestion = async (field, value) => {
    const res = await window.kadal.challans.deleteSuggestion(field, value);
    if (res.success) {
      if (field === 'receiverAddress') setAddressSuggestions(prev => prev.filter(v => v !== value));
      if (field === 'receiverContact') setContactSuggestions(prev => prev.filter(v => v !== value));
      if (field === 'truckNumber') setTruckSuggestions(prev => prev.filter(v => v !== value));
      addToast('success', 'Suggestion removed');
    } else {
      addToast('error', res.error || 'Failed to remove suggestion');
    }
  };

  const set = (key, val) => {
    if (key === 'truckNumber' && String(val || '').trim()) {
      setTruckError('');
    }
    setChallanForm({ ...challanForm, [key]: val });
  };

  if (loading) return <div className="loading"><div className="spinner"></div></div>;

  if (preview) {
    const seenItems = new Set();
    let hasDuplicate = false;
    (challanItems || []).forEach(it => {
      const namePart = String(it.itemName || '').trim().toLowerCase();
      const sizePart = String(it.size || '').trim().toLowerCase();
      const key = `${namePart}|${sizePart}`;
      if (seenItems.has(key)) hasDuplicate = true;
      seenItems.add(key);
    });

    return (
      <div>
        <button className="btn btn-outline mb-4" onClick={() => setPreview(false)}>← Back to Edit</button>
        {hasDuplicate && (
          <div style={{ marginBottom: 16, padding: 12, background: 'rgba(245,158,11,0.1)', border: '1px solid var(--warning)', borderRadius: 'var(--radius-sm)', color: 'var(--warning)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10 }}>
            <AlertCircle size={18} /> It seems items are duplicate please check before submit/approved
          </div>
        )}
        <div className="challan-preview">
          <div className="challan-preview-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              {settings?.company_logo ? (
                <img src={settings.company_logo} alt="Company Logo" style={{ maxHeight: 180, maxWidth: 350, objectFit: 'contain', marginBottom: 8 }} />
              ) : (
                <h2 style={{ fontSize: 20, fontWeight: 800 }}>{settings?.company_name || 'KA Design Accessories LTD'}</h2>
              )}
              {settings?.company_address && <p style={{ fontSize: 12, fontWeight: 'bold' }}>{settings.company_address}</p>}
              {settings?.company_phone && <p style={{ fontSize: 12, fontWeight: 'bold' }}>Phone: {settings.company_phone}</p>}
              {settings?.company_email && <p style={{ fontSize: 12, fontWeight: 'bold' }}>Email: {settings.company_email}</p>}
            </div>
            <div style={{ textAlign: 'right' }}>
              <h3 style={{ color: '#6366f1', fontSize: 16 }}>DELIVERY CHALLAN</h3>
              <p>No: {challanNumber}</p>
              <p>Date: {new Date().toLocaleDateString('en-GB')}</p>
              {challanForm?.truckNumber && <p style={{ fontWeight: 600 }}>Truck No: {challanForm.truckNumber}</p>}
              {distinctItemPiNumbers.length > 0 && (
                <p style={{ fontWeight: 600, color: 'var(--primary)', margin: '4px 0 0 0' }}>
                  Ref PI: {distinctItemPiNumbers.join(', ')}
                </p>
              )}
            </div>
          </div>
          <div style={{ marginBottom: 16 }}>
            <p><strong>To:</strong> {challanForm?.receiverName}</p>
            {challanForm?.receiverContact && <p>Contact: {challanForm.receiverContact}</p>}
            {challanForm?.receiverAddress && <p>Address: {challanForm.receiverAddress}</p>}
            <p><strong>Truck Number:</strong> {challanForm?.truckNumber || '-'}</p>
          </div>
          {/* Column & Row Resizing Toolbar */}
          <div className="table-resize-toolbar no-print">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#475569', fontWeight: 500 }}>
              <Move size={12} /> Drag column (↔) or row (↕) borders to resize
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11, color: '#64748b' }}>Row:</span>
              <button
                type="button"
                className={`btn btn-xs ${challanPaddingY === 3 ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setChallanPaddingY(3)}
              >
                Compact
              </button>
              <button
                type="button"
                className={`btn btn-xs ${challanPaddingY === 6 ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setChallanPaddingY(6)}
              >
                Normal
              </button>
              <button
                type="button"
                className={`btn btn-xs ${challanPaddingY === 10 ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setChallanPaddingY(10)}
              >
                Spacious
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={handleResetChallanSizes}
                style={{ marginLeft: 4 }}
                title="Reset column and row sizes"
              >
                <RotateCcw size={11} style={{ marginRight: 3 }} /> Reset
              </button>
            </div>
          </div>

          <table style={{ tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: `${challanColWidths.sl}px` }} />
              <col style={{ width: `${challanColWidths.item}px` }} />
              <col style={{ width: `${challanColWidths.code}px` }} />
              <col style={{ width: `${challanColWidths.variant}px` }} />
              <col style={{ width: `${challanColWidths.buyer}px` }} />
              <col style={{ width: `${challanColWidths.order}px` }} />
              <col style={{ width: `${challanColWidths.orderQty}px` }} />
              <col style={{ width: `${challanColWidths.qty}px` }} />
              <col style={{ width: `${challanColWidths.balance}px` }} />
              <col style={{ width: `${challanColWidths.unit}px` }} />
            </colgroup>
            <thead>
              <tr style={{ height: challanRowHeights.header ? `${challanRowHeights.header}px` : undefined }}>
                <th style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                  #
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('sl', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                  Item
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('item', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                  Code
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('code', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                  Size/Color
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('variant', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                  Buyer
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('buyer', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                  Order No
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('order', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, textAlign: 'right', position: 'relative' }}>
                  Order Qty
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('orderQty', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, textAlign: 'right', position: 'relative' }}>
                  Qty
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('qty', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, textAlign: 'right', position: 'relative' }}>
                  Balance
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('balance', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
                <th style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                  Unit
                  <div className="table-col-resizer no-print" onMouseDown={(e) => handleChallanColMouseDown('unit', e)} title="Drag column width (↔)" />
                  <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown('header', e)} title="Drag row height (↕)" />
                </th>
              </tr>
            </thead>
            <tbody>
              {(challanItems || []).map((item, idx) => {
                const totalAfter = (item.totalDelivered || 0) + item.quantity;
                const balance = item.orderQuantity ? (item.orderQuantity - totalAfter) : null;
                const rowKey = `row_${idx}`;
                return (
                  <tr key={idx} style={{ height: challanRowHeights[rowKey] ? `${challanRowHeights[rowKey]}px` : undefined }}>
                    <td style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {idx + 1}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ fontWeight: 600, padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.itemName}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td className="text-mono" style={{ fontSize: 11, padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.itemCode}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.size} / {item.color}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.buyerName || '-'}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.orderNumber || '-'}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ textAlign: 'right', padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.orderQuantity || '-'}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.quantity}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: balance < 0 ? 'var(--danger)' : 'inherit', padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {balance !== null ? balance : '-'}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                    <td style={{ padding: `${challanPaddingY}px 8px`, position: 'relative' }}>
                      {item.unit}
                      <div className="table-row-resizer no-print" onMouseDown={(e) => handleChallanRowMouseDown(rowKey, e)} title="Drag row height (↕)" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ marginBottom: 40, marginTop: 24 }}>
            <p style={{ fontSize: 12 }}><strong>Notes:</strong> {challanForm?.notes || 'None'}</p>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <div style={{ width: '22%' }}>
              <div style={{ borderTop: '1px solid #000', textAlign: 'center', paddingTop: 4, fontSize: 11 }}>Signature of the Recipient</div>
            </div>
            <div style={{ width: '22%' }}>
              <div style={{ borderTop: '1px solid #000', textAlign: 'center', paddingTop: 4, fontSize: 11 }}>Store Incharge</div>
            </div>
            <div style={{ width: '22%' }}>
              <div style={{ borderTop: '1px solid #000', textAlign: 'center', paddingTop: 4, fontSize: 11 }}>Prepared By</div>
            </div>
            <div style={{ width: '22%' }}>
              <div style={{ borderTop: '1px solid #000', textAlign: 'center', paddingTop: 4, fontSize: 11 }}>Authorized Signature</div>
            </div>
          </div>

        </div>
        <div style={{ marginTop: 20, display: 'flex', justifyContent: 'flex-end', gap: 12 }}>
          <button className="btn btn-outline" onClick={() => window.print()} title="Print Challan">
            <Printer size={15} style={{ marginRight: 4 }} /> Print Challan
          </button>
          <button className="btn btn-outline" onClick={() => setPreview(false)}>Edit More</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? 'Processing...' : 'Confirm & Create Challan'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="challan-create-container">
      <div className="card challan-card">
        <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 className="card-title">New Delivery Challan</h3>
          <div className="text-muted text-mono" style={{ fontSize: 13 }}>Next No: {challanNumber}</div>
        </div>

        {/* Link to Proforma Invoice (PI) */}
        <div style={{ 
          marginBottom: 18, 
          padding: '14px 16px', 
          background: selectedPiId ? 'rgba(99,102,241,0.06)' : 'var(--bg-card-hover, rgba(0,0,0,0.02))', 
          border: `1.5px solid ${selectedPiId ? 'var(--primary)' : 'var(--border)'}`, 
          borderRadius: 8 
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>
                <FileCheck size={16} color="var(--primary)" />
                Link to Proforma Invoice (PI) <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(Auto-links when delivering PI items)</span>
              </label>
              <select
                className="form-input"
                value={selectedPiId || ''}
                onChange={e => handlePiSelect(e.target.value)}
                style={{ width: '100%', fontSize: 13, background: 'var(--bg-base)' }}
              >
                <option value="">-- No PI Linked (General Standalone Dispatch) --</option>
                {availablePis.map(p => (
                  <option key={p.id} value={p.id}>
                    PI #{p.pi_number} — {p.applicant_name} {p.buyer ? `(Buyer: ${p.buyer})` : ''} [{p.status}]
                  </option>
                ))}
              </select>
            </div>

            {distinctItemPiNumbers.length > 1 && (
            <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 6, background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.28)', fontSize: 12, color: 'var(--text)' }}>
              <strong>Multi-PI Challan:</strong> Items on this challan span <strong>{distinctItemPiNumbers.length} PIs</strong> ({distinctItemPiNumbers.join(', ')}). Each item will reconcile strictly against its own PI &amp; Bill.
            </div>
          )}
          {selectedPi && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => handleImportItemsFromPi(selectedPi)}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}
                >
                  <Layers size={14} /> Import Items from PI ({selectedPi.items?.length || 0})
                </button>
              </div>
            )}
          </div>
          {distinctItemPiNumbers.length > 1 && (
            <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 6, background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.28)', fontSize: 12, color: 'var(--text)' }}>
              <strong>Multi-PI Challan:</strong> Items on this challan span <strong>{distinctItemPiNumbers.length} PIs</strong> ({distinctItemPiNumbers.join(', ')}). Each item will reconcile strictly against its own PI &amp; Bill.
            </div>
          )}
          {selectedPi && (
            <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--border)', fontSize: 12, color: 'var(--text-muted)', display: 'flex', flexWrap: 'wrap', gap: 16 }}>
              <span><strong>Applicant:</strong> {selectedPi.applicant_name}</span>
              {selectedPi.buyer && <span><strong>Buyer:</strong> {selectedPi.buyer}</span>}
              <span><strong>Ordered Items:</strong> {selectedPi.items?.length || 0}</span>
              <span><strong>Total Qty:</strong> {selectedPi.total_quantity}</span>
              <span><strong>Status:</strong> <span className="badge badge-info" style={{ fontSize: 10 }}>{selectedPi.status}</span></span>
            </div>
          )}
        </div>

        <div className="form-row">
          <div className="form-group" style={{ flex: 1.5 }}>
            <label className="form-label">Select Receiver (Factory/Employee) *</label>
            <select 
              className="form-input" 
              value={challanForm?.receiverId || ''} 
              onChange={e => {
                const recId = Number(e.target.value);
                const rec = (recipients || []).find(r => r.id === recId);
                if (rec) {
                  setChallanForm({
                    ...challanForm,
                    receiverId: rec.id,
                    receiverName: rec.name,
                    receiverContact: rec.contact_info || '',
                    receiverAddress: rec.receiver_address || ''
                  });
                } else {
                  setChallanForm({ ...challanForm, receiverId: '', receiverName: '' });
                }
              }}
            >
              <option value="">Select Managed Receiver...</option>
              {(recipients || []).map(r => <option key={r.id} value={r.id}>{r.name} ({r.type})</option>)}
            </select>
          </div>
          <SuggestionInput 
            label="Contact Person / Phone"
            value={challanForm?.receiverContact}
            onChange={v => set('receiverContact', v)}
            suggestions={contactSuggestions}
            field="receiverContact"
            placeholder="Auto-filled if available"
            onDelete={deleteSuggestion}
          />
        </div>

        <div className="form-row">
          <div style={{ flex: 1.5 }}>
            <SuggestionInput 
              label="Delivery Address"
              value={challanForm?.receiverAddress}
              onChange={v => set('receiverAddress', v)}
              suggestions={addressSuggestions}
              field="receiverAddress"
              placeholder="Full address"
              disabled={!canEditChallan}
              onDelete={deleteSuggestion}
            />
          </div>
          <SuggestionInput
            label="Truck Number"
            required
            error={truckError}
            value={challanForm?.truckNumber}
            onChange={v => set('truckNumber', v)}
            suggestions={truckSuggestions}
            field="truckNumber"
            placeholder="Enter Truck Number..."
            disabled={!canEditChallan}
            onDelete={deleteSuggestion}
          />
        </div>

        <div className="challan-items-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h4 style={{ fontSize: 14, fontWeight: 600 }}>Items to Deliver</h4>
            {canEditChallan && (
              <button
                className="btn btn-outline btn-sm"
                onClick={() => openModal('CHALLAN_BROWSER', {
                  items,
                  distinctValues,
                  lockedItemIds,
                  ...(subcontract ? {
                    selectedItemIds: (challanItems || []).map(i => i.itemId),
                    onSelect: (it) => setChallanItems(prev => {
                      if (prev.some(p => p.itemId === it.itemId)) return prev;
                      return [...prev, it];
                    }),
                  } : {}),
                })}
              >
                <Search size={14} /> Browse Inventory
              </button>
            )}
          </div>

          <div className="table-wrapper">
            <table className="data-table">
              <thead><tr><th>Item</th><th>Order No</th><th>Order Qty</th><th>Delivered</th><th>Stock</th><th>Balance</th><th>Quantity</th><th>Unit</th>{canEditChallan && <th></th>}</tr></thead>
              <tbody>
                {(challanItems || []).map((item, idx) => {
                  const totalAfter = (item.totalDelivered || 0) + item.quantity;
                  const balance = item.orderQuantity ? (item.orderQuantity - totalAfter) : null;
                  return (
                    <tr key={idx}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{item.itemName}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {item.itemCode} | {item.size} {item.color}
                          {item.piNumber && (
                            <span style={{ marginLeft: 6, padding: '1px 6px', borderRadius: 4, background: 'rgba(99,102,241,0.12)', color: 'var(--primary)', fontWeight: 600, fontSize: 10 }}>
                              PI: {item.piNumber}
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ fontSize: 12 }}>{item.orderNumber || '-'}</td>
                      <td className="text-mono">{item.orderQuantity || '-'}</td>
                      <td className="text-mono">{totalAfter}</td>
                      <td className="text-mono fw-bold" style={{ color: (item.available || 0) <= 5 ? 'var(--danger)' : 'var(--success)' }}>{item.available || 0}</td>
                      <td className="text-mono" style={{ fontWeight: 700, color: balance < 0 ? 'var(--danger)' : 'var(--primary)' }}>
                        {balance !== null ? balance : '-'}
                      </td>
                      <td>
                        <input className="form-input text-center" type="number" min="1" value={item.quantity} onChange={e => updateItemQty(idx, e.target.value)} style={{ width: 70, padding: '4px 8px' }} />
                      </td>
                      <td className="text-muted">{item.unit}</td>
                      <td>
                        <button className="btn btn-ghost btn-icon btn-sm" onClick={() => removeItem(idx)}><Trash2 size={14} color="var(--danger)" /></button>
                      </td>
                    </tr>
                  );
                })}
                {(!challanItems || challanItems.length === 0) && (
                  <tr><td colSpan={9} className="text-center text-muted" style={{ padding: 24 }}>No items added yet. Browse inventory to add.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="form-group mt-4">
          <label className="form-label">Notes</label>
          <textarea className="form-textarea" value={challanForm?.notes || ''} onChange={e => set('notes', e.target.value)} rows={2} placeholder="Optional notes..."></textarea>
        </div>

        <div className="modal-footer" style={{ padding: '16px 0 0 0', borderTop: '1px solid var(--border)' }}>
          <button className="btn btn-outline" onClick={() => { setTruckError(''); clearChallan(); }}>Clear Form</button>
          <div style={{ flex: 1 }}></div>
          <button className="btn btn-outline" onClick={handlePreview} disabled={!challanItems || challanItems.length === 0}>Preview Challan</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving || !challanItems || challanItems.length === 0}>
            {saving ? 'Saving...' : 'Create Challan'}
          </button>
        </div>
      </div>
    </div>
  );
}

const SuggestionInput = ({ label, value, onChange, suggestions, field, placeholder, disabled, onDelete, required, error }) => {
  const [show, setShow] = useState(false);
  const [filtered, setFiltered] = useState([]);
  const [isFocused, setIsFocused] = useState(false);

  const isFilled = (val) => {
    if (val === null || val === undefined) return false;
    if (typeof val === 'string') return val.trim().length > 0;
    if (typeof val === 'number') return val >= 0;
    return !!val;
  };

  useEffect(() => {
    if (!value || (isFocused && suggestions.includes(value))) {
      setFiltered(suggestions);
    } else {
      setFiltered(suggestions.filter(s => s.toLowerCase().includes(value.toLowerCase())));
    }
  }, [value, suggestions, isFocused]);

  return (
    <div className="form-group" style={{ position: 'relative', flex: 1 }}>
      <label className="form-label">{label}{required ? ' *' : ''}</label>
      <div style={{ position: 'relative' }}>
        <input 
          className={`form-input ${error ? 'error' : (isFilled(value) ? 'filled' : '')}`} 
          value={value || ''} 
          onChange={e => {
            onChange(e.target.value);
            setShow(true);
          }} 
          onFocus={() => {
            setShow(true);
            setIsFocused(true);
          }}
          onBlur={() => {
            // Delay to allow onClick to fire
            setTimeout(() => {
              setShow(false);
              setIsFocused(false);
            }, 200);
          }}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete="off"
        />
        {show && filtered?.length > 0 && (
          <div className="custom-suggestions" onMouseDown={e => e.preventDefault()}>
            {filtered.map((s, i) => (
              <div 
                key={i} 
                className={`suggestion-item ${s === value ? 'active' : ''}`} 
                onClick={() => {
                  onChange(s);
                  setShow(false);
                }}
              >
                <span>{s}</span>
                <button 
                  className="btn-delete-suggestion" 
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(field, s);
                  }}
                  type="button"
                  title="Remove suggestion"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {error && <div className="form-error">{error}</div>}
    </div>
  );
};
