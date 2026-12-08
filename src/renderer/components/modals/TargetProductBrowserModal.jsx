import SearchableSelect from '../ui/SearchableSelect';
import React, { useState, useMemo, useEffect } from 'react';
import useStore from '../../store/useStore';
import PaginationBar from '../common/PaginationBar';
import { Search, CheckCircle, Lock, RotateCcw } from 'lucide-react';

const PAGE_SIZE = 50;

export default function TargetProductBrowserModal({ data }) {
  const { closeModal, setModalMinimized, modal, addToast } = useStore();
  const { items: allItems = [], onSelect, initialSelectedIds = [], alreadyIssuedTargetMap = {}, onOpenReissue } = data;
  const isMinimized = modal?.isMinimized;

  const [selectedIds, setSelectedIds] = useState(initialSelectedIds);
  const [filters, setFilters] = useState({ search: '', buyer: '', category: '', size: '', color: '', style: '', purchaseNo: '', orderNumber: '' });
  const [currentPage, setCurrentPage] = useState(0);

  const sizes = useMemo(() => [...new Set(allItems.map(i => i.size).filter(Boolean))], [allItems]);
  const colors = useMemo(() => [...new Set(allItems.map(i => i.color).filter(Boolean))], [allItems]);
  const buyers = useMemo(() => [...new Set(allItems.map(i => i.buyer_name).filter(Boolean))], [allItems]);
  const categories = useMemo(() => [...new Set(allItems.map(i => i.category_name).filter(Boolean))], [allItems]);
  const styles = useMemo(() => [...new Set(allItems.map(i => i.style_name).filter(Boolean))], [allItems]);
  const purchases = useMemo(() => [...new Set(allItems.map(i => i.purchase_no).filter(Boolean))], [allItems]);
  const orders = useMemo(() => [...new Set(allItems.map(i => i.order_number).filter(Boolean))], [allItems]);

  const filteredItems = useMemo(() => {
    const s = filters.search.toLowerCase();
    return allItems.filter(it => {
      const matchSearch = !s || 
        (it.name || '').toLowerCase().includes(s) || 
        (it.item_code || '').toLowerCase().includes(s) || 
        (it.buyer_name || '').toLowerCase().includes(s) ||
        (it.purchase_no || '').toLowerCase().includes(s) ||
        (it.order_number || '').toLowerCase().includes(s) ||
        (it.style_name || '').toLowerCase().includes(s);
        
      const matchBuyer = !filters.buyer || it.buyer_name === filters.buyer;
      const matchCategory = !filters.category || it.category_name === filters.category;
      const matchSize = !filters.size || it.size === filters.size;
      const matchColor = !filters.color || it.color === filters.color;
      const matchStyle = !filters.style || it.style_name === filters.style;
      const matchPurchase = !filters.purchaseNo || it.purchase_no === filters.purchaseNo;
      const matchOrder = !filters.orderNumber || it.order_number === filters.orderNumber;
      return matchSearch && matchBuyer && matchCategory && matchSize && matchColor && matchStyle && matchPurchase && matchOrder;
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

  const selectProduct = (item) => {
    const issuedInfo = alreadyIssuedTargetMap[item.id] || alreadyIssuedTargetMap[Number(item.id)];
    if (issuedInfo) {
      addToast(
        'warning',
        issuedInfo.isPendingApproval
          ? `"${item.name}" already has a pending production issue awaiting approval and cannot be issued again.`
          : `"${item.name}" is already issued for production (${issuedInfo.issueId}). Only Reissue is allowed.`
      );
      return;
    }
    if (!selectedIds.includes(item.id)) {
      setSelectedIds([...selectedIds, item.id]);
    }
    if (onSelect) onSelect(item);
    addToast('success', `Added "${item.name}" as target product`);
  };

  const clearFilters = () => setFilters({ search: '', buyer: '', category: '', size: '', color: '', style: '', purchaseNo: '', orderNumber: '' });
  const hasFilters = Object.values(filters).some(v => v);

  return (
    <div className={`modal-overlay ${isMinimized ? 'minimized-mode' : ''}`}>
      <div className={`modal modal-lg ${isMinimized ? 'minimized' : ''}`} onClick={e => e.stopPropagation()} style={{ maxWidth: 1100, width: '95vw' }}>
        <div className="modal-header">
          <h3 className="modal-title">Browse Inventory — Select Target Finished Product(s)</h3>
          <div className="modal-controls">
            <button className="btn-control btn-minimize" onClick={() => setModalMinimized(!isMinimized)} title={isMinimized ? 'Restore' : 'Minimize'}>{isMinimized ? '+' : '-'}</button>
            <button className="btn-control btn-close" onClick={closeModal} title="Close">✕</button>
          </div>
        </div>
        <div className="modal-body">
          {/* Search bar */}
          <div className="search-bar mb-3" style={{ maxWidth: '100%' }}>
            <Search size={16} />
            <input className="form-input" placeholder="Search by name, code, or buyer..." value={filters.search} onChange={e => setFilters({ ...filters, search: e.target.value })} style={{ fontSize: 14 }} />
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
              {styles.map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.purchaseNo} onValueChange={value => setFilters({ ...filters, purchaseNo: value })} style={{ width: 130, fontSize: 12 }}>
              <option value="">All Purchases</option>
              {purchases.map((v, i) => <option key={i} value={v}>{v}</option>)}
            </SearchableSelect>
            <SearchableSelect className="form-select" value={filters.orderNumber} onValueChange={value => setFilters({ ...filters, orderNumber: value })} style={{ width: 130, fontSize: 12 }}>
              <option value="">All Orders</option>
              {orders.map((v, i) => <option key={i} value={v}>{v}</option>)}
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
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>Showing {filteredItems.length} of {allItems.length} items</div>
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
                  <th style={{ textAlign: 'right' }}>Order Qty</th>
                  <th style={{ textAlign: 'right' }}>Stock</th>
                  <th>Unit</th>
                  <th style={{ width: 165 }}></th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 && <tr><td colSpan={9} className="text-center text-muted" style={{ padding: 30 }}>No items match your filters</td></tr>}
                {paginatedItems.map(item => {
                  const isAdded = selectedIds.includes(item.id);
                  const issuedInfo = alreadyIssuedTargetMap[item.id] || alreadyIssuedTargetMap[Number(item.id)];
                  return (
                    <tr key={item.id} style={issuedInfo ? { opacity: 0.78 } : undefined}>
                      <td>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{item.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{item.item_code}{item.size ? ` | ${item.size}` : ''}{item.color ? ` | ${item.color}` : ''}</div>
                      </td>
                      <td style={{ fontSize: 12 }}>{item.category_name || '-'}</td>
                      <td style={{ fontSize: 12 }}>{item.buyer_name || '-'}</td>
                      <td style={{ fontSize: 12 }}>{item.style_name || '-'}</td>
                      <td style={{ fontSize: 12 }}>{item.order_number || '-'}</td>
                      <td className="text-right text-mono" style={{ fontSize: 12 }}>{item.order_quantity || '-'}</td>
                      <td className="text-right text-mono fw-bold" style={{ color: item.current_stock <= 0 ? 'var(--danger)' : item.current_stock <= (item.min_stock_level || 5) ? 'var(--warning)' : 'var(--success)' }}>
                        {item.current_stock}
                      </td>
                      <td style={{ fontSize: 12 }}>{item.unit}</td>
                      <td>
                        {issuedInfo ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                            <span
                              className="badge badge-warning"
                              style={{ fontSize: 10, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              title={issuedInfo.isPendingApproval
                                ? 'Already pending approval for production issue. Cannot be issued again.'
                                : `Already issued as Target Item in ${issuedInfo.issueId}${issuedInfo.recipientName ? ` (${issuedInfo.recipientName})` : ''}. Only Reissue is allowed.`}
                            >
                              <Lock size={10} /> {issuedInfo.isPendingApproval ? 'Pending Issue' : `Issued (${issuedInfo.issueId})`}
                            </span>
                            {!issuedInfo.isPendingApproval && issuedInfo.issueDbId && onOpenReissue && (
                              <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                style={{ fontSize: 10, padding: '2px 8px' }}
                                title={`Open ${issuedInfo.issueId} to Reissue items`}
                                onClick={() => {
                                  closeModal();
                                  onOpenReissue(issuedInfo.issueDbId);
                                  addToast('info', `Opened ${issuedInfo.issueId} for Reissue ("${item.name}" is already issued for production)`);
                                }}
                              >
                                <RotateCcw size={10} /> Reissue Only
                              </button>
                            )}
                          </div>
                        ) : (
                          <button 
                            className={`btn btn-sm ${isAdded ? 'btn-primary' : 'btn-outline'}`} 
                            onClick={() => selectProduct(item)} 
                            style={{ fontSize: 11 }}
                          >
                            <CheckCircle size={12} /> {isAdded ? 'Added ✓' : 'Add'}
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
        <div className="modal-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="text-muted" style={{ fontSize: 13 }}>
            {selectedIds.length > 0 ? `${selectedIds.length} target product(s) linked to issue` : 'Click "Add" on any finished products to link them to this issue'}
          </span>
          <button className="btn btn-primary" onClick={closeModal}>Done</button>
        </div>
      </div>
    </div>
  );
}
