import SearchableSelect from '../ui/SearchableSelect';
import React, { useState, useMemo, useEffect } from 'react';
import useStore from '../../store/useStore';
import PaginationBar from '../common/PaginationBar';
import { Plus, Search } from 'lucide-react';

const PAGE_SIZE = 50;

export default function ChallanBrowserModal({ data }) {
  const { closeModal, setModalMinimized, modal, challanItems, setChallanItems, addToast } = useStore();
  const { items: allItems = [], distinctValues = {} } = data;
  const isMinimized = modal?.isMinimized;

  const [filters, setFilters] = useState({ search: '', style: '', order: '', purchase: '', buyer: '', category: '', size: '', color: '' });
  const [deliveredMap, setDeliveredMap] = useState({});
  const [currentPage, setCurrentPage] = useState(0);

  React.useEffect(() => {
    let mounted = true;
    window.kadal.challans.getAllTotalDelivered().then(res => {
      if (mounted && res.success) setDeliveredMap(res.data);
    }).catch(e => console.error("Failed to load total delivered", e));
    return () => { mounted = false; };
  }, []);

  const sizes = useMemo(() => [...new Set(allItems.map(i => i.size).filter(Boolean))], [allItems]);
  const colors = useMemo(() => [...new Set(allItems.map(i => i.color).filter(Boolean))], [allItems]);
  const buyers = useMemo(() => [...new Set(allItems.map(i => i.buyer_name).filter(Boolean))], [allItems]);
  const categories = useMemo(() => [...new Set(allItems.map(i => i.category_name).filter(Boolean))], [allItems]);

  const filteredItems = useMemo(() => {
    const s = filters.search.toLowerCase();
    return allItems.filter(it => {
      const matchSearch = !s || 
        (it.name || '').toLowerCase().includes(s) || 
        (it.item_code || '').toLowerCase().includes(s) || 
        (it.buyer_name || '').toLowerCase().includes(s) ||
        (it.style_name || '').toLowerCase().includes(s) ||
        (it.order_number || '').toLowerCase().includes(s) ||
        (it.purchase_no || '').toLowerCase().includes(s);
      const matchStyle = !filters.style || it.style_name === filters.style;
      const matchOrder = !filters.order || it.order_number === filters.order;
      const matchPurchase = !filters.purchase || it.purchase_no === filters.purchase;
      const matchBuyer = !filters.buyer || it.buyer_name === filters.buyer;
      const matchCategory = !filters.category || it.category_name === filters.category;
      const matchSize = !filters.size || it.size === filters.size;
      const matchColor = !filters.color || it.color === filters.color;
      return matchSearch && matchStyle && matchOrder && matchPurchase && matchBuyer && matchCategory && matchSize && matchColor;
    });
  }, [allItems, filters]);

  useEffect(() => {
    setCurrentPage(0);
  }, [filters]);

  const totalPages = Math.ceil(filteredItems.length / PAGE_SIZE);
  const paginatedItems = useMemo(() => {
    const start = currentPage * PAGE_SIZE;
    return filteredItems.slice(start, start + PAGE_SIZE);
  }, [filteredItems, currentPage]);

  const addItem = async (item) => {
    if (item.current_stock <= 0) return addToast('error', `"${item.name}" has no stock`);
    if (data.onSelect) {
      if (data.selectedItemIds && data.selectedItemIds.includes(item.id)) return addToast('warning', 'Already added');
      let totalDelivered = 0;
      try {
        const res = await window.kadal.challans.getTotalDelivered(item.id);
        if (res.success) totalDelivered = res.data;
      } catch (e) {}
      data.onSelect({
        itemId: item.id, itemName: item.name, itemCode: item.item_code,
        size: item.size, color: item.color, unit: item.unit, available: item.current_stock,
        buyerName: item.buyer_name || '', styleName: item.style_name || '', purchaseNo: item.purchase_no || '',
        orderNumber: item.order_number || '', orderQuantity: item.order_quantity || 0,
        totalDelivered,
        quantity: 1, notes: '',
      });
      addToast('success', `Added ${item.name}`);
      return;
    }
    if (challanItems.some(i => i.itemId === item.id)) return addToast('warning', 'Already added');

    let totalDelivered = 0;
    try {
      const res = await window.kadal.challans.getTotalDelivered(item.id);
      if (res.success) totalDelivered = res.data;
    } catch (e) {}

    setChallanItems([...challanItems, {
      itemId: item.id, itemName: item.name, itemCode: item.item_code,
      size: item.size, color: item.color, unit: item.unit, available: item.current_stock,
      buyerName: item.buyer_name || '', styleName: item.style_name || '', purchaseNo: item.purchase_no || '',
      orderNumber: item.order_number || '', orderQuantity: item.order_quantity || 0,
      totalDelivered,
      quantity: 1, notes: '',
    }]);
    addToast('success', `Added ${item.name}`);
  };

  const clearFilters = () => setFilters({ search: '', style: '', order: '', purchase: '', buyer: '', category: '', size: '', color: '' });
  const hasFilters = Object.values(filters).some(v => v);

  return (
    <div className={`modal-overlay ${isMinimized ? 'minimized-mode' : ''}`}>
      <div className={`modal modal-lg ${isMinimized ? 'minimized' : ''}`} onClick={e => e.stopPropagation()} style={{ maxWidth: 1300, width: '95vw' }}>
        <div className="modal-header">
          <h3 className="modal-title">Browse Inventory — Select Items for Challan</h3>
          <div className="modal-controls">
            <button className="btn-control btn-minimize" onClick={() => setModalMinimized(!isMinimized)} title={isMinimized ? 'Restore' : 'Minimize'}>{isMinimized ? '+' : '-'}</button>
            <button className="btn-control btn-close" onClick={closeModal} title="Close">✕</button>
          </div>
        </div>
        <div className="modal-body">
          {/* Search bar */}
          <div className="search-bar mb-3" style={{ maxWidth: '100%' }}>
            <Search size={16} />
            <input className="form-input" placeholder="Search by name, code, style, order, or purchase..." value={filters.search} onChange={e => setFilters({ ...filters, search: e.target.value })} style={{ fontSize: 14 }} />
          </div>
          {/* Filter row */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <SearchableSelect className="form-select" value={filters.category} onValueChange={value => setFilters({ ...filters, category: value })} style={{ width: 130, fontSize: 12 }}>
              <option value="">All Categories</option>
              {categories.map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.buyer} onValueChange={value => setFilters({ ...filters, buyer: value })} style={{ width: 130, fontSize: 12 }}>
              <option value="">All Buyers</option>
              {buyers.map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.style} onValueChange={value => setFilters({ ...filters, style: value })} style={{ width: 130, fontSize: 12 }}>
              <option value="">All Styles</option>
              {(distinctValues.styles || []).map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.order} onValueChange={value => setFilters({ ...filters, order: value })} style={{ width: 130, fontSize: 12 }}>
              <option value="">All Orders</option>
              {(distinctValues.orders || []).map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.purchase} onValueChange={value => setFilters({ ...filters, purchase: value })} style={{ width: 130, fontSize: 12 }}>
              <option value="">All Purchase</option>
              {(distinctValues.purchases || []).map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.size} onValueChange={value => setFilters({ ...filters, size: value })} style={{ width: 110, fontSize: 12 }}>
              <option value="">All Sizes</option>
              {sizes.map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.color} onValueChange={value => setFilters({ ...filters, color: value })} style={{ width: 110, fontSize: 12 }}>
              <option value="">All Colors</option>
              {colors.map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            {hasFilters && <button className="btn btn-ghost btn-sm" onClick={clearFilters} style={{ fontSize: 11 }}>✕ Clear</button>}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>Showing {filteredItems.length} of {allItems.length} items • {challanItems.length} selected</div>
          <PaginationBar
            position="top"
            currentPage={currentPage}
            totalPages={totalPages}
            totalItems={filteredItems.length}
            pageSize={PAGE_SIZE}
            onPageChange={setCurrentPage}
          />
          {/* Table */}
          <div className="table-wrapper" style={{ maxHeight: 380 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Item Details</th>
                  <th>Category</th>
                  <th>Buyer</th>
                  <th>Style</th>
                  <th>Order No</th>
                  <th>Purchase</th>
                  <th style={{ textAlign: 'right' }}>Order Qty</th>
                  <th style={{ textAlign: 'right' }}>Delivered</th>
                  <th style={{ textAlign: 'right' }}>Balance</th>
                  <th style={{ textAlign: 'right' }}>Stock</th>
                  <th>Unit</th>
                  <th style={{ width: 70 }}></th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 && <tr><td colSpan={12} className="text-center text-muted" style={{ padding: 30 }}>No items match your filters</td></tr>}
                {paginatedItems.map(item => {
                  const added = challanItems.some(i => i.itemId === item.id);
                  const isLocked = data.lockedItemIds?.has(item.id);
                  const delivered = deliveredMap[item.id] || 0;
                  const balance = item.order_quantity ? (item.order_quantity - delivered) : null;
                  
                  return (
                    <tr key={item.id} style={{ opacity: (added || isLocked) ? 0.5 : 1 }}>
                      <td>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{item.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{item.item_code}{item.size ? ` | ${item.size}` : ''}{item.color ? ` | ${item.color}` : ''}</div>
                      </td>
                      <td style={{ fontSize: 12 }}>{item.category_name || '-'}</td>
                      <td style={{ fontSize: 12 }}>{item.buyer_name || '-'}</td>
                      <td style={{ fontSize: 12 }}>{item.style_name || '-'}</td>
                      <td style={{ fontSize: 12 }}>{item.order_number || '-'}</td>
                      <td style={{ fontSize: 12 }}>{item.purchase_no || '-'}</td>
                      <td className="text-right text-mono" style={{ fontSize: 12 }}>{item.order_quantity || '-'}</td>
                      <td className="text-right text-mono" style={{ fontSize: 12 }}>{delivered}</td>
                      <td className="text-right text-mono" style={{ fontSize: 12, fontWeight: 600, color: balance < 0 ? 'var(--danger)' : 'var(--primary)' }}>
                        {balance !== null ? balance : '-'}
                      </td>
                      <td className="text-right text-mono fw-bold" style={{ color: item.current_stock <= 0 ? 'var(--danger)' : item.current_stock <= (item.min_stock_level || 5) ? 'var(--warning)' : 'var(--success)' }}>
                        {item.current_stock}
                      </td>
                      <td style={{ fontSize: 12 }}>{item.unit}</td>
                      <td>
                        {isLocked ? (
                          <span className="badge badge-warning" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>Pending Approval</span>
                        ) : (
                          <button className="btn btn-outline btn-sm" onClick={() => addItem(item)} disabled={item.current_stock <= 0 || added} style={{ fontSize: 11 }}>
                            {added ? '✓' : <><Plus size={12} /> Add</>}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationBar
            position="bottom"
            currentPage={currentPage}
            totalPages={totalPages}
            totalItems={filteredItems.length}
            pageSize={PAGE_SIZE}
            onPageChange={setCurrentPage}
          />
        </div>
        <div className="modal-footer">
          <span className="text-muted" style={{ fontSize: 13 }}>{challanItems.length} items selected</span>
          <button className="btn btn-primary" onClick={closeModal}>Done</button>
        </div>
      </div>
    </div>
  );
}
