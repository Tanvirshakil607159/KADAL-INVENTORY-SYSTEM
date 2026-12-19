import React, { useState, useEffect, useCallback, useMemo } from 'react';
import useStore from '../../store/useStore';
import SuggestionInput from '../ui/SuggestionInput';
import SearchableSelect from '../ui/SearchableSelect';
import {
  Plus, Search, Package, ArrowDownCircle, ArrowUpCircle, Edit2, Trash2,
  History, Layers, Building, FileText, RefreshCw, Box
} from 'lucide-react';
import {
  hasLeadingOrTrailingSpace,
  findLeadingTrailingSpaceFields,
  formatLeadingTrailingSpaceWarning,
  describeSpacePosition,
} from '../../../shared/order-style-purchase-validation.mjs';

export default function SubcontractInventoryTab({ onDataChanged }) {
  const { addToast, showConfirm, user } = useStore();
  const [subView, setSubView] = useState('all'); // 'all' | 'RAW' | 'PRODUCT' | 'movements'
  const [items, setItems] = useState([]);
  const [movements, setMovements] = useState([]);
  const [categories, setCategories] = useState([]);
  const [units, setUnits] = useState([]);
  const [buyers, setBuyers] = useState([]);
  const [recipients, setRecipients] = useState([]);
  const [distinctValues, setDistinctValues] = useState({ names: [], colors: [], sizes: [], styles: [], purchases: [], orders: [] });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [orderFilter, setOrderFilter] = useState('');

  // Item Modal State
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [itemRole, setItemRole] = useState('RAW'); // 'RAW' (Client Raw Material) | 'PRODUCT' (Target/Produced Item)
  const [savingItem, setSavingItem] = useState(false);
  const [errors, setErrors] = useState({});
  const [form, setForm] = useState({
    itemCode: '',
    subcontractClient: '',
    subcontractRef: '',
    name: '',
    categoryId: '',
    size: '',
    color: '',
    unit: 'pcs',
    openingStock: 0,
    minStockLevel: 0,
    buyerName: '',
    styleName: '',
    purchaseNo: '',
    orderNumber: '',
    orderQuantity: 0,
    unitPrice: 0,
    currency: 'USD',
    conversionRate: '',
    notes: '',
  });

  // Stock In/Out Modal State (for receiving additional client raw materials or adjustments)
  const [stockModalItem, setStockModalItem] = useState(null);
  const [stockMoveType, setStockMoveType] = useState('IN');
  const [stockQty, setStockQty] = useState('');
  const [stockRef, setStockRef] = useState('');
  const [stockNotes, setStockNotes] = useState('');
  const [savingStock, setSavingStock] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [itRes, txRes, catRes, unitRes, buyRes, recRes, dvRes] = await Promise.all([
        window.kadal.items.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.stock.getTransactions({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.categories.getAll().catch(() => ({ success: false })),
        window.kadal.units.getAll().catch(() => ({ success: false })),
        window.kadal.buyers.getAll().catch(() => ({ success: false })),
        window.kadal.recipients.getAll().catch(() => ({ success: false })),
        window.kadal.items.getDistinctValues({ subcontract: true }).catch(() => ({ success: false })),
      ]);
      if (itRes?.success) setItems(itRes.data || []);
      if (txRes?.success) setMovements(txRes.data || []);
      if (catRes?.success) setCategories((catRes.data || []).filter(c => c.is_active !== 0 && c.is_active !== false));
      if (unitRes?.success) setUnits((unitRes.data || []).filter(u => u.is_active !== 0 && u.is_active !== false));
      if (buyRes?.success) setBuyers(buyRes.data || []);
      if (recRes?.success) setRecipients(recRes.data || []);
      if (dvRes?.success && dvRes.data) setDistinctValues(dvRes.data);
    } catch (e) {
      addToast('error', 'Failed to load subcontract inventory');
    }
    setLoading(false);
  }, [addToast]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const clientOptions = useMemo(() => {
    const set = new Set();
    (recipients || []).forEach(r => { if (r.name) set.add(r.name); });
    (items || []).forEach(i => { if (i.subcontract_client) set.add(i.subcontract_client); });
    return [...set].sort();
  }, [recipients, items]);

  const orderOptions = useMemo(() => {
    const set = new Set();
    (items || []).forEach(i => { if (i.order_number) set.add(i.order_number); });
    return [...set].sort();
  }, [items]);

  const filteredItems = useMemo(() => {
    return (items || []).filter(it => {
      if (subView === 'RAW' && it.subcontract_role !== 'RAW') return false;
      if (subView === 'PRODUCT' && it.subcontract_role !== 'PRODUCT') return false;
      if (clientFilter && (it.subcontract_client || '') !== clientFilter) return false;
      if (orderFilter && (it.order_number || '') !== orderFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = [
          it.item_code, it.name, it.subcontract_client, it.subcontract_ref,
          it.buyer_name, it.style_name, it.order_number, it.purchase_no, it.size, it.color
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, subView, clientFilter, orderFilter, search]);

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

  const handleCheckBlurSpace = (key, label, val) => {
    if (!hasLeadingOrTrailingSpace(val)) return;
    setErrors(prev => ({ ...prev, [key]: 'Space before or after is not allowed' }));
    warnSpacePopup([{ key, label, value: val, position: describeSpacePosition(val) }]);
  };

  const openCreateModal = async (role = 'RAW') => {
    setEditingItem(null);
    setItemRole(role);
    setErrors({});
    const defaultUnit = units[0]?.name || 'pcs';
    const defaultCat = categories[0]?.id || '';
    setForm({
      itemCode: 'SC-...',
      subcontractClient: clientFilter || '',
      subcontractRef: '',
      name: '',
      categoryId: defaultCat,
      size: '',
      color: '',
      unit: defaultUnit,
      openingStock: 0,
      minStockLevel: 0,
      buyerName: '',
      styleName: '',
      purchaseNo: '',
      orderNumber: '',
      orderQuantity: 0,
      unitPrice: 0,
      currency: role === 'PRODUCT' ? 'USD' : 'BDT',
      conversionRate: '',
      notes: '',
    });
    setItemModalOpen(true);
    try {
      const codeRes = await window.kadal.items.getNextCode({ subcontract: true });
      if (codeRes?.success && codeRes.data) {
        setForm(prev => ({ ...prev, itemCode: codeRes.data }));
      }
    } catch (e) {}
  };

  const openEditModal = (it) => {
    const role = it.subcontract_role === 'PRODUCT' ? 'PRODUCT' : 'RAW';
    setEditingItem(it);
    setItemRole(role);
    setErrors({});
    setForm({
      itemCode: it.item_code || '',
      subcontractClient: it.subcontract_client || '',
      subcontractRef: it.subcontract_ref || '',
      name: it.name || '',
      categoryId: it.category_id || '',
      size: it.size || '',
      color: it.color || '',
      unit: it.unit || 'pcs',
      openingStock: it.opening_stock || 0,
      minStockLevel: it.min_stock_level || 0,
      buyerName: it.buyer_name || '',
      styleName: it.style_name || '',
      purchaseNo: it.purchase_no || '',
      orderNumber: it.order_number || '',
      orderQuantity: it.order_quantity || 0,
      unitPrice: it.unit_price || 0,
      currency: it.currency || 'USD',
      conversionRate: it.conversion_rate || '',
      notes: it.notes || '',
    });
    setItemModalOpen(true);
  };

  const handleSaveItem = async () => {
    const spacedFields = findLeadingTrailingSpaceFields([
      { key: 'styleName', label: 'Style Name', value: form.styleName },
      { key: 'purchaseNo', label: 'Purchase No', value: form.purchaseNo },
      { key: 'orderNumber', label: 'Order Number', value: form.orderNumber },
    ]);
    if (spacedFields.length > 0) {
      setErrors(prev => {
        const next = { ...prev };
        spacedFields.forEach(f => { next[f.key] = 'Space before or after is not allowed'; });
        return next;
      });
      warnSpacePopup(spacedFields);
      return;
    }

    const e = {};
    if (!String(form.subcontractClient || '').trim()) e.subcontractClient = 'Client Name is required';
    if (!String(form.name || '').trim()) e.name = 'Item Name is required';
    if (!form.categoryId) e.categoryId = 'Category is required';
    if (!String(form.unit || '').trim()) e.unit = 'Unit is required';

    if (itemRole === 'RAW') {
      if (!editingItem && !String(form.subcontractRef || '').trim()) {
        e.subcontractRef = 'Client Challan / Reference No is required';
      }
      if (!editingItem && Number(form.openingStock) < 0) {
        e.openingStock = 'Invalid quantity';
      }
    } else {
      if (!String(form.buyerName || '').trim()) e.buyerName = 'Buyer is required';
      if (!String(form.orderNumber || '').trim()) e.orderNumber = 'Order Number is required';
      if (!String(form.styleName || '').trim()) e.styleName = 'Style Name is required';
      if (!String(form.purchaseNo || '').trim()) e.purchaseNo = 'Purchase No is required';
      if (!(Number(form.orderQuantity) > 0)) e.orderQuantity = 'Order Quantity must be > 0';
      if (Number(form.unitPrice) < 0) e.unitPrice = 'Invalid rate';
      if (form.currency === 'USD' && Number(form.unitPrice) > 0 && !(Number(form.conversionRate) > 0)) {
        e.conversionRate = 'Conversion rate (> 0) required for USD';
      }
    }

    setErrors(e);
    if (Object.keys(e).length > 0) {
      addToast('error', 'Please fill in all required Subcontract item fields');
      return;
    }

    setSavingItem(true);
    try {
      const payload = {
        ...form,
        isSubcontract: true,
        subcontractRole: itemRole,
        subcontractClient: String(form.subcontractClient || '').trim(),
        subcontractRef: String(form.subcontractRef || '').trim(),
        sourceType: itemRole === 'PRODUCT' ? 'PRODUCTION' : 'SOURCE',
        openingStock: itemRole === 'PRODUCT' ? 0 : (Number(form.openingStock) || 0),
        orderQuantity: Number(form.orderQuantity) || 0,
        minStockLevel: Number(form.minStockLevel) || 0,
        unitPrice: Number(form.unitPrice) || 0,
        conversionRate: form.currency === 'USD' && Number(form.conversionRate) > 0 ? Number(form.conversionRate) : null,
      };

      const res = editingItem
        ? await window.kadal.items.update(editingItem.id, payload)
        : await window.kadal.items.create(payload);

      if (res?.success) {
        const pending = Boolean(res.pendingApproval || res.data?.pendingApproval);
        if (pending) {
          addToast('info', editingItem ? 'Subcontract item edit sent for Admin/Super Admin approval' : 'Subcontract item sent for Admin approval');
        } else {
          addToast('success', editingItem ? 'Subcontract item updated!' : (itemRole === 'RAW' ? 'Client raw material added to Subcontract Inventory!' : 'Subcontract target product created!'));
        }
        setItemModalOpen(false);
        await loadAll();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || res?.data?.error || 'Failed to save item');
      }
    } catch (err) {
      addToast('error', err.message || 'Error saving subcontract item');
    }
    setSavingItem(false);
  };

  const handleDeleteItem = async (it) => {
    const ok = await showConfirm({
      title: 'Delete Subcontract Item',
      message: `Delete "${it.name}" (${it.item_code}) from Subcontract Inventory?`,
      type: 'danger',
      confirmText: 'Delete',
    });
    if (!ok) return;
    const res = await window.kadal.items.delete(it.id);
    if (res?.success) {
      addToast('success', 'Subcontract item deleted');
      await loadAll();
      if (onDataChanged) onDataChanged();
    } else {
      addToast('error', res?.error || 'Failed to delete item');
    }
  };

  const openStockModal = (it, type = 'IN') => {
    setStockModalItem(it);
    setStockMoveType(type);
    setStockQty('');
    setStockRef(it.subcontract_ref || '');
    setStockNotes(it.subcontract_client ? `Client: ${it.subcontract_client}` : '');
  };

  const handleSaveStockMove = async () => {
    const qty = Number(stockQty);
    if (!(qty > 0)) {
      addToast('error', 'Enter a valid quantity greater than 0');
      return;
    }
    if (stockMoveType === 'IN' && !stockRef.trim()) {
      addToast('error', 'Client Challan / Reference No is required when receiving raw materials');
      return;
    }
    if (stockMoveType === 'OUT' && qty > Number(stockModalItem.current_stock || 0)) {
      addToast('error', `Insufficient stock. Available: ${stockModalItem.current_stock}`);
      return;
    }

    setSavingStock(true);
    try {
      const res = await window.kadal.stock.addMovement({
        itemId: stockModalItem.id,
        type: stockMoveType,
        quantity: qty,
        unitPrice: stockModalItem.unit_price || 0,
        currency: stockModalItem.currency || 'BDT',
        conversionRate: stockModalItem.conversion_rate || null,
        reference: stockRef.trim() ? `Client Challan: ${stockRef.trim()}` : (stockMoveType === 'IN' ? 'Client Raw Material In' : 'Subcontract Stock Out'),
        notes: stockNotes.trim() || null,
        requestId: `sc-move-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      });
      if (res?.success) {
        if (res.data?.pendingApproval || res.pendingApproval) {
          addToast('info', 'Stock movement submitted for Admin approval');
        } else {
          addToast('success', `${stockMoveType === 'IN' ? 'Received' : 'Deducted'} ${qty} ${stockModalItem.unit} for ${stockModalItem.name}`);
        }
        setStockModalItem(null);
        await loadAll();
        if (onDataChanged) onDataChanged();
      } else {
        addToast('error', res?.error || res?.data?.error || 'Stock update failed');
      }
    } catch (err) {
      addToast('error', err.message || 'Stock movement failed');
    }
    setSavingStock(false);
  };

  const rawCount = useMemo(() => items.filter(i => i.subcontract_role === 'RAW').length, [items]);
  const prodCount = useMemo(() => items.filter(i => i.subcontract_role === 'PRODUCT').length, [items]);

  return (
    <div>
      {/* Sub-navigation & Action Toolbar */}
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="toolbar-left" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, flex: 1 }}>
          <button className={`btn btn-sm ${subView === 'all' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setSubView('all')}>
            All Items ({items.length})
          </button>
          <button className={`btn btn-sm ${subView === 'RAW' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setSubView('RAW')}>
            <ArrowDownCircle size={14} /> Client Raw Materials ({rawCount})
          </button>
          <button className={`btn btn-sm ${subView === 'PRODUCT' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setSubView('PRODUCT')}>
            <Layers size={14} /> Target / Produced Products ({prodCount})
          </button>
          <button className={`btn btn-sm ${subView === 'movements' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setSubView('movements')}>
            <History size={14} /> Client Intake & Stock Log ({movements.length})
          </button>
        </div>
        <div className="toolbar-right" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-outline btn-sm" onClick={loadAll} title="Refresh"><RefreshCw size={14} /></button>
          <button className="btn btn-primary btn-sm" onClick={() => openCreateModal('RAW')}>
            <ArrowDownCircle size={15} /> + Receive Client Raw Material
          </button>
          <button className="btn btn-primary btn-sm" style={{ background: 'var(--success)', borderColor: 'var(--success)' }} onClick={() => openCreateModal('PRODUCT')}>
            <Plus size={15} /> + Add Target Product (For PI & Production)
          </button>
        </div>
      </div>

      {subView !== 'movements' && (
        <div className="toolbar" style={{ marginTop: 8, gap: 10, flexWrap: 'wrap' }}>
          <div className="search-bar" style={{ flex: 1, minWidth: 240, maxWidth: 420 }}>
            <Search size={16} />
            <input
              className="form-input"
              placeholder="Search code (SC-...), item, client, ref, order, style, purchase..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <SearchableSelect className="form-select" value={clientFilter} onValueChange={setClientFilter} style={{ width: 'auto', minWidth: 180 }}>
            <option value="">All Clients</option>
            {clientOptions.map((c, idx) => <option key={idx} value={c}>{c}</option>)}
          </SearchableSelect>
          <SearchableSelect className="form-select" value={orderFilter} onValueChange={setOrderFilter} style={{ width: 'auto', minWidth: 160 }}>
            <option value="">All Orders</option>
            {orderOptions.map((o, idx) => <option key={idx} value={o}>{o}</option>)}
          </SearchableSelect>
        </div>
      )}

      {loading ? (
        <div className="loading"><div className="spinner"></div></div>
      ) : subView === 'movements' ? (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Subcontract Raw Material Intake & Stock Movements</h3>
          </div>
          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Code</th>
                  <th>Item</th>
                  <th>Type</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Before → After</th>
                  <th>Reference / Client Challan</th>
                  <th>Notes</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {movements.length === 0 ? (
                  <tr><td colSpan={9} className="text-center text-muted" style={{ padding: 28 }}>No subcontract stock movements recorded yet.</td></tr>
                ) : movements.map(tx => (
                  <tr key={tx.id}>
                    <td style={{ fontSize: 12 }}>{tx.created_at ? new Date(tx.created_at).toLocaleString('en-GB') : '-'}</td>
                    <td className="text-mono">{tx.item_code}</td>
                    <td style={{ fontWeight: 600 }}>{tx.item_name}</td>
                    <td>
                      <span className={`badge ${tx.type === 'IN' ? 'badge-success' : 'badge-warning'}`}>{tx.type}</span>
                    </td>
                    <td className="text-right text-mono fw-bold">{tx.quantity} {tx.item_unit}</td>
                    <td className="text-right text-mono" style={{ fontSize: 12 }}>{tx.stock_before} → {tx.stock_after}</td>
                    <td>{tx.reference || '-'}</td>
                    <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{tx.notes || '-'}</td>
                    <td style={{ fontSize: 12 }}>{tx.created_by_name || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="empty-state">
          <Package size={46} strokeWidth={1.2} />
          <h3>No Subcontract Items Found</h3>
          <p>Start by clicking <strong>+ Receive Client Raw Material</strong> when a client delivers raw materials, and <strong>+ Add Target Product</strong> to define the finished subcontract product for PI & Production.</p>
        </div>
      ) : (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>SC Code</th>
                <th>Role</th>
                <th>Client & Ref</th>
                <th>Item Details</th>
                <th>Buyer / Order / Style / Purchase</th>
                <th className="text-right">Order Qty</th>
                <th className="text-right">In Stock</th>
                <th className="text-right">Rate</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map(it => {
                const isProd = it.subcontract_role === 'PRODUCT';
                return (
                  <tr key={it.id}>
                    <td className="text-mono fw-bold" style={{ color: 'var(--accent)' }}>{it.item_code}</td>
                    <td>
                      <span className={`badge ${isProd ? 'badge-info' : 'badge-warning'}`}>
                        {isProd ? 'Target / Produced' : 'Client Raw Mat.'}
                      </span>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{it.subcontract_client || '-'}</div>
                      {it.subcontract_ref && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Ref: {it.subcontract_ref}</div>}
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{it.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {[it.category_name, it.size, it.color].filter(Boolean).join(' • ') || '-'}
                      </div>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <div><strong>{it.buyer_name || '-'}</strong></div>
                      <div className="text-muted">
                        {[
                          it.order_number ? `Ord: ${it.order_number}` : null,
                          it.style_name ? `Style: ${it.style_name}` : null,
                          it.purchase_no ? `PO: ${it.purchase_no}` : null,
                        ].filter(Boolean).join(' | ') || '-'}
                      </div>
                    </td>
                    <td className="text-right text-mono">{it.order_quantity ? `${Number(it.order_quantity).toLocaleString()} ${it.unit}` : '-'}</td>
                    <td className="text-right text-mono fw-bold" style={{ color: Number(it.current_stock) > 0 ? 'var(--success)' : 'var(--text-muted)' }}>
                      {Number(it.current_stock || 0).toLocaleString()} {it.unit}
                    </td>
                    <td className="text-right text-mono">
                      {Number(it.unit_price || 0) > 0
                        ? `${it.currency === 'USD' ? '$' : '৳'}${Number(it.unit_price).toFixed(4)}`
                        : <span className="text-muted" style={{ fontSize: 11 }}>Client Free-Issue</span>}
                    </td>
                    <td className="text-right">
                      <div style={{ display: 'inline-flex', gap: 4 }}>
                        {!isProd && (
                          <button
                            className="btn btn-outline btn-xs"
                            title="Receive More Raw Material from Client"
                            onClick={() => openStockModal(it, 'IN')}
                          >
                            <ArrowDownCircle size={13} /> Receive In
                          </button>
                        )}
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          title="Stock Out / Adjust"
                          onClick={() => openStockModal(it, 'OUT')}
                        >
                          <ArrowUpCircle size={14} />
                        </button>
                        <button className="btn btn-ghost btn-icon btn-sm" title="Edit Item" onClick={() => openEditModal(it)}>
                          <Edit2 size={14} />
                        </button>
                        {(['Admin', 'Super Admin'].includes(user?.roleName || user?.role_name)) && (
                          <button className="btn btn-ghost btn-icon btn-sm" title="Delete Item" onClick={() => handleDeleteItem(it)}>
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
      )}

      {/* Create / Edit Subcontract Item Modal */}
      {itemModalOpen && (
        <div className="modal-overlay" onClick={() => setItemModalOpen(false)}>
          <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                {editingItem
                  ? `Edit Subcontract Item (${form.itemCode})`
                  : itemRole === 'RAW'
                    ? 'Receive Client-Provided Raw Material'
                    : 'Add Subcontract Target / Finished Product'}
              </h3>
              <button className="btn-control btn-close" onClick={() => setItemModalOpen(false)}>✕</button>
            </div>
            <div className="modal-body">
              {!editingItem && (
                <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${itemRole === 'RAW' ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => setItemRole('RAW')}
                    style={{ flex: 1 }}
                  >
                    1. Client-Provided Raw Material (Stock In)
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${itemRole === 'PRODUCT' ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => setItemRole('PRODUCT')}
                    style={{ flex: 1 }}
                  >
                    2. Target / Produced Product (For PI & Delivery)
                  </button>
                </div>
              )}

              <div className="form-row">
                <div className="form-group" style={{ maxWidth: 150 }}>
                  <label className="form-label">Subcontract Code</label>
                  <input className="form-input text-mono" value={form.itemCode} disabled />
                </div>
                <SuggestionInput
                  label="Client Name (Providing Raw Material)"
                  required
                  value={form.subcontractClient}
                  onChange={v => setForm(f => ({ ...f, subcontractClient: v }))}
                  suggestions={clientOptions}
                  placeholder="Select or type Client company name..."
                  error={errors.subcontractClient}
                />
                <div className="form-group" style={{ flex: 1 }}>
                  <label className="form-label">Client Challan / Ref No {itemRole === 'RAW' && !editingItem ? '*' : ''}</label>
                  <input
                    className={`form-input ${errors.subcontractRef ? 'error' : ''}`}
                    value={form.subcontractRef}
                    onChange={e => setForm(f => ({ ...f, subcontractRef: e.target.value }))}
                    placeholder="e.g. CL-CH-2026-104"
                  />
                  {errors.subcontractRef && <div className="form-error">{errors.subcontractRef}</div>}
                </div>
              </div>

              <div className="form-row">
                <SuggestionInput
                  label={itemRole === 'RAW' ? 'Raw Material Name' : 'Finished Product Name'}
                  required
                  value={form.name}
                  onChange={v => setForm(f => ({ ...f, name: v }))}
                  suggestions={distinctValues.names || []}
                  placeholder={itemRole === 'RAW' ? 'e.g. Polyester Yarn / Satin Tape Roll' : 'e.g. Printed Care Label / Woven Main Label'}
                  error={errors.name}
                />
                <div className="form-group" style={{ flex: 0.8 }}>
                  <label className="form-label">Category *</label>
                  <select className={`form-select ${errors.categoryId ? 'error' : ''}`} value={form.categoryId} onChange={e => setForm(f => ({ ...f, categoryId: e.target.value }))}>
                    <option value="">Select Category...</option>
                    {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {errors.categoryId && <div className="form-error">{errors.categoryId}</div>}
                </div>
                <div className="form-group" style={{ maxWidth: 130 }}>
                  <label className="form-label">Unit *</label>
                  <select className="form-select" value={form.unit} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))}>
                    {units.map(u => <option key={u.id} value={u.name}>{u.name}</option>)}
                    {units.length === 0 && <option value="pcs">pcs</option>}
                  </select>
                </div>
              </div>

              <div className="form-row">
                <SuggestionInput
                  label="Size"
                  value={form.size}
                  onChange={v => setForm(f => ({ ...f, size: v }))}
                  suggestions={distinctValues.sizes || []}
                  placeholder="e.g. 25mm / L / N/A"
                />
                <SuggestionInput
                  label="Color"
                  value={form.color}
                  onChange={v => setForm(f => ({ ...f, color: v }))}
                  suggestions={distinctValues.colors || []}
                  placeholder="e.g. Black / White"
                />
                <SuggestionInput
                  label={`Buyer Name ${itemRole === 'PRODUCT' ? '*' : ''}`}
                  value={form.buyerName}
                  onChange={v => setForm(f => ({ ...f, buyerName: v }))}
                  suggestions={(buyers || []).map(b => b.name)}
                  placeholder="Buyer name..."
                  error={errors.buyerName}
                />
              </div>

              <div className="form-row">
                <SuggestionInput
                  label={`Order Number ${itemRole === 'PRODUCT' ? '*' : ''}`}
                  value={form.orderNumber}
                  onChange={v => {
                    setForm(f => ({ ...f, orderNumber: v }));
                    setErrors(prev => ({
                      ...prev,
                      orderNumber: hasLeadingOrTrailingSpace(v) ? 'Space before or after is not allowed' : undefined,
                    }));
                  }}
                  onBlurValue={v => handleCheckBlurSpace('orderNumber', 'Order Number', v)}
                  suggestions={distinctValues.orders || []}
                  placeholder="Order No (no leading/trailing space)"
                  error={errors.orderNumber}
                />
                <SuggestionInput
                  label={`Style Name ${itemRole === 'PRODUCT' ? '*' : ''}`}
                  value={form.styleName}
                  onChange={v => {
                    setForm(f => ({ ...f, styleName: v }));
                    setErrors(prev => ({
                      ...prev,
                      styleName: hasLeadingOrTrailingSpace(v) ? 'Space before or after is not allowed' : undefined,
                    }));
                  }}
                  onBlurValue={v => handleCheckBlurSpace('styleName', 'Style Name', v)}
                  suggestions={distinctValues.styles || []}
                  placeholder="Style Name (no leading/trailing space)"
                  error={errors.styleName}
                />
                <SuggestionInput
                  label={`Purchase No ${itemRole === 'PRODUCT' ? '*' : ''}`}
                  value={form.purchaseNo}
                  onChange={v => {
                    setForm(f => ({ ...f, purchaseNo: v }));
                    setErrors(prev => ({
                      ...prev,
                      purchaseNo: hasLeadingOrTrailingSpace(v) ? 'Space before or after is not allowed' : undefined,
                    }));
                  }}
                  onBlurValue={v => handleCheckBlurSpace('purchaseNo', 'Purchase No', v)}
                  suggestions={distinctValues.purchases || []}
                  placeholder="Purchase No (no leading/trailing space)"
                  error={errors.purchaseNo}
                />
              </div>

              <div className="form-row">
                {itemRole === 'RAW' && !editingItem && (
                  <div className="form-group">
                    <label className="form-label">Received Qty from Client *</label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      className={`form-input ${errors.openingStock ? 'error' : ''}`}
                      value={form.openingStock}
                      onChange={e => setForm(f => ({ ...f, openingStock: e.target.value }))}
                    />
                    {errors.openingStock && <div className="form-error">{errors.openingStock}</div>}
                  </div>
                )}
                <div className="form-group">
                  <label className="form-label">Order Quantity {itemRole === 'PRODUCT' ? '*' : '(Optional)'}</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className={`form-input ${errors.orderQuantity ? 'error' : ''}`}
                    value={form.orderQuantity}
                    onChange={e => setForm(f => ({ ...f, orderQuantity: e.target.value }))}
                  />
                  {errors.orderQuantity && <div className="form-error">{errors.orderQuantity}</div>}
                </div>
                <div className="form-group">
                  <label className="form-label">{itemRole === 'RAW' ? 'Unit Price (0 if Free-Issued)' : 'Subcontract Service Rate *'}</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className={`form-input ${errors.unitPrice ? 'error' : ''}`}
                    value={form.unitPrice}
                    onChange={e => setForm(f => ({ ...f, unitPrice: e.target.value }))}
                  />
                </div>
                <div className="form-group" style={{ maxWidth: 120 }}>
                  <label className="form-label">Currency</label>
                  <select className="form-select" value={form.currency} onChange={e => setForm(f => ({ ...f, currency: e.target.value }))}>
                    <option value="USD">USD ($)</option>
                    <option value="BDT">BDT (৳)</option>
                  </select>
                </div>
                {form.currency === 'USD' && Number(form.unitPrice) > 0 && (
                  <div className="form-group" style={{ maxWidth: 150 }}>
                    <label className="form-label">USD → BDT Rate *</label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      className={`form-input ${errors.conversionRate ? 'error' : ''}`}
                      value={form.conversionRate}
                      onChange={e => setForm(f => ({ ...f, conversionRate: e.target.value }))}
                      placeholder="e.g. 122"
                    />
                    {errors.conversionRate && <div className="form-error">{errors.conversionRate}</div>}
                  </div>
                )}
              </div>

              <div className="form-group">
                <label className="form-label">Remarks / Notes</label>
                <input
                  className="form-input"
                  value={form.notes}
                  onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                  placeholder="Optional subcontract remarks..."
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setItemModalOpen(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSaveItem} disabled={savingItem}>
                {savingItem ? 'Saving...' : (editingItem ? 'Save Changes' : 'Save Subcontract Item')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Receive More Raw Material / Stock Out Modal */}
      {stockModalItem && (
        <div className="modal-overlay" onClick={() => setStockModalItem(null)}>
          <div className="modal" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                {stockMoveType === 'IN' ? 'Receive Client Raw Material' : 'Subcontract Stock Out'} — {stockModalItem.item_code}
              </h3>
              <button className="btn-control btn-close" onClick={() => setStockModalItem(null)}>✕</button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, background: 'var(--bg-tertiary)', borderRadius: 8, marginBottom: 14, fontSize: 13 }}>
                <div><strong>{stockModalItem.name}</strong></div>
                <div className="text-muted">Client: {stockModalItem.subcontract_client || '-'} | Current Stock: <strong>{stockModalItem.current_stock} {stockModalItem.unit}</strong></div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Movement Type</label>
                  <select className="form-select" value={stockMoveType} onChange={e => setStockMoveType(e.target.value)}>
                    <option value="IN">Stock IN (Received from Client)</option>
                    <option value="OUT">Stock OUT (Return / Deduct)</option>
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">Quantity ({stockModalItem.unit}) *</label>
                  <input type="number" min="0" step="any" className="form-input" value={stockQty} onChange={e => setStockQty(e.target.value)} autoFocus />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">Client Challan / Reference No {stockMoveType === 'IN' ? '*' : ''}</label>
                <input className="form-input" value={stockRef} onChange={e => setStockRef(e.target.value)} placeholder="Client delivery challan number..." />
              </div>
              <div className="form-group">
                <label className="form-label">Notes</label>
                <input className="form-input" value={stockNotes} onChange={e => setStockNotes(e.target.value)} placeholder="Optional notes..." />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setStockModalItem(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSaveStockMove} disabled={savingStock}>
                {savingStock ? 'Processing...' : (stockMoveType === 'IN' ? 'Confirm Receipt into Stock' : 'Confirm Stock Out')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
