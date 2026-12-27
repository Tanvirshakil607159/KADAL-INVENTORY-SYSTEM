import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  FileSpreadsheet, FileText, RefreshCw, Repeat, Package, Factory,
  Truck, Landmark, ArrowUpDown, ArrowUp, ArrowDown, RotateCcw
} from 'lucide-react';
import SearchableSelect from '../ui/SearchableSelect';
import useStore from '../../store/useStore';
import { todayLocal } from '../../utils/localDate';

const NUMERIC_SORT_KEYS = new Set([
  'intake_or_order_qty', 'issued_qty', 'consumed_qty', 'wip_qty', 'produced_qty',
  'current_stock', 'dispatched_qty', 'received_qty', 'balance_qty', 'unit_price', 'total_value',
  'total_quantity', 'fulfillment_pct', 'total_amount',
]);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusBadgeClass(codeOrStatus) {
  switch (codeOrStatus) {
    case 'BILLED': return 'badge-success';
    case 'READY_TO_BILL':
    case 'READY TO BILL': return 'badge-info';
    case 'PI_CREATED':
    case 'PI CREATED':
    case 'ACTIVE': return 'badge-primary';
    case 'CLIENT_MATERIAL':
    case 'CLIENT MATERIAL': return 'badge-warning';
    default: return 'badge-secondary';
  }
}

export default function SubcontractReportView() {
  const { addToast } = useStore();
  const [viewMode, setViewMode] = useState('ALL'); // 'ALL' | 'RAW' | 'PRODUCT' | 'PIS'
  const [reportData, setReportData] = useState({ rows: [], pis: [], clients: [], summary: {} });
  const [loading, setLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [clientName, setClientName] = useState('');
  const [buyerName, setBuyerName] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const [styleName, setStyleName] = useState('');
  const [purchaseNo, setPurchaseNo] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [billingStatus, setBillingStatus] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [distinctValues, setDistinctValues] = useState({ styles: [], orders: [], purchases: [], buyers: [] });
  const [categoriesList, setCategoriesList] = useState([]);
  const [allClients, setAllClients] = useState([]);
  const [companyInfo, setCompanyInfo] = useState({
    name: 'K.A. DESIGN ACCESSORIES LIMITED',
    address: 'Tek, Kathora, Shalna, Gazipur',
  });
  const [sortConfig, setSortConfig] = useState({ key: 'item_code', direction: 'asc' });

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [dvRes, catRes, setRes] = await Promise.allSettled([
        window.kadal.items.getDistinctValues({ subcontract: true }),
        window.kadal.categories.getAll(),
        window.kadal.settings.getAll(),
      ]);
      if (cancelled) return;
      if (dvRes.status === 'fulfilled' && dvRes.value?.success) {
        setDistinctValues(dvRes.value.data || { styles: [], orders: [], purchases: [], buyers: [] });
      }
      if (catRes.status === 'fulfilled') {
        const c = catRes.value;
        setCategoriesList(c?.success ? (c.data || []) : (Array.isArray(c) ? c : []));
      }
      if (setRes.status === 'fulfilled' && setRes.value?.success) {
        const s = setRes.value.data || {};
        setCompanyInfo({
          name: (s.company_name || 'K.A. DESIGN ACCESSORIES LIMITED').toUpperCase(),
          address: s.company_address || 'Tek, Kathora, Shalna, Gazipur',
        });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const roleFilter = (viewMode === 'RAW' || viewMode === 'PRODUCT') ? viewMode : 'ALL';
      const res = await window.kadal.reports.subcontractReport({
        role: roleFilter,
        search: debouncedSearch || undefined,
        clientName: clientName || undefined,
        buyerName: buyerName || undefined,
        orderNumber: orderNumber || undefined,
        styleName: styleName || undefined,
        purchaseNo: purchaseNo || undefined,
        categoryId: categoryId || undefined,
        billingStatus: billingStatus !== 'ALL' ? billingStatus : undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      });
      if (res?.success && res.data) {
        setReportData(res.data);
        if (Array.isArray(res.data.clients) && res.data.clients.length > 0) {
          setAllClients((prev) => Array.from(new Set([...prev, ...res.data.clients])).sort());
        }
      } else {
        addToast('error', res?.error || 'Failed to load Subcontract report');
      }
    } catch (err) {
      addToast('error', err?.message || 'Failed to load Subcontract report');
    }
    setLoading(false);
  }, [
    viewMode, debouncedSearch, clientName, buyerName, orderNumber,
    styleName, purchaseNo, categoryId, billingStatus, dateFrom, dateTo, addToast,
  ]);

  useEffect(() => { loadReport(); }, [loadReport]);

  const handleSort = useCallback((key) => {
    setSortConfig((prev) => ({
      key,
      direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc',
    }));
  }, []);

  const activeRows = useMemo(() => {
    const base = viewMode === 'PIS' ? (reportData.pis || []) : (reportData.rows || []);
    if (!sortConfig.key) return base;
    return [...base].sort((a, b) => {
      let va = a[sortConfig.key];
      let vb = b[sortConfig.key];
      if (NUMERIC_SORT_KEYS.has(sortConfig.key)) {
        va = Number(va) || 0;
        vb = Number(vb) || 0;
        return sortConfig.direction === 'asc' ? va - vb : vb - va;
      }
      const cmp = String(va || '').localeCompare(String(vb || ''), undefined, { numeric: true, sensitivity: 'base' });
      return sortConfig.direction === 'asc' ? cmp : -cmp;
    });
  }, [viewMode, reportData, sortConfig]);

  const hasFilters = Boolean(
    search || clientName || buyerName || orderNumber || styleName ||
    purchaseNo || categoryId || billingStatus !== 'ALL' || dateFrom || dateTo
  );

  const resetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setClientName('');
    setBuyerName('');
    setOrderNumber('');
    setStyleName('');
    setPurchaseNo('');
    setCategoryId('');
    setBillingStatus('ALL');
    setDateFrom('');
    setDateTo('');
  };

  const buildSubtitles = useCallback(() => {
    const sum = reportData.summary || {};
    const subs = [];
    if (dateFrom || dateTo) {
      subs.push(`Period: ${dateFrom || 'Start'} to ${dateTo || 'Present'}`);
    }
    const filterParts = [];
    if (viewMode === 'RAW') filterParts.push('Scope: Client Raw Materials');
    else if (viewMode === 'PRODUCT') filterParts.push('Scope: Target / Produced Products');
    else if (viewMode === 'PIS') filterParts.push('Scope: Subcontract PIs & Commercial Bills');
    if (clientName) filterParts.push(`Client: ${clientName}`);
    if (buyerName) filterParts.push(`Buyer: ${buyerName}`);
    if (orderNumber) filterParts.push(`Order: ${orderNumber}`);
    if (styleName) filterParts.push(`Style: ${styleName}`);
    if (purchaseNo) filterParts.push(`Purchase: ${purchaseNo}`);
    if (filterParts.length > 0) subs.push(filterParts.join('    |    '));
    subs.push(
      `Client Raw Items: ${sum.rawItemCount || 0} (In Hand: ${Number(sum.rawStockInHand || 0).toLocaleString()})    |    ` +
      `Target Products: ${sum.productItemCount || 0} (Order: ${Number(sum.productOrderQty || 0).toLocaleString()}, Dispatched: ${Number(sum.productDispatchedQty || 0).toLocaleString()}, Recv: ${Number(sum.productReceivedQty || 0).toLocaleString()})    |    ` +
      `SC PIs: ${sum.piCount || 0} (Billed: ${sum.billedCount || 0})`
    );
    return subs;
  }, [reportData.summary, dateFrom, dateTo, viewMode, clientName, buyerName, orderNumber, styleName, purchaseNo]);

  const handleExportExcel = useCallback(async () => {
    if (activeRows.length === 0) return;
    const isDesktop = Boolean(window.kadal?.window);
    const exportType = viewMode === 'PIS' ? 'subcontractPis' : 'subcontract';
    const reportTitle = viewMode === 'PIS'
      ? 'Subcontract PI & Commercial Bill Summary'
      : 'Subcontract Lifecycle Report';

    if (isDesktop) {
      const res = await window.kadal.reports.exportExcel(exportType, activeRows, {
        reportTitle,
        subtitles: buildSubtitles(),
      });
      if (res?.success) addToast('success', 'Subcontract Excel exported');
      else addToast('error', res?.error || 'Export failed');
      return;
    }

    // Browser CSV download (UTF-8 BOM for Excel)
    let headers = [];
    let csvRows = [];
    if (viewMode === 'PIS') {
      headers = ['SC PI Number', 'PI Date', 'Client / Applicant', 'Buyer', 'Order Qty', 'Dispatched', 'Received', 'Recv %', 'Challans', 'Commercial Bill', 'Status', 'Currency', 'Total Value'];
      csvRows = activeRows.map((r) => [
        r.pi_number,
        r.pi_date ? new Date(r.pi_date).toLocaleDateString('en-GB') : '',
        r.applicant_name,
        r.buyer_name,
        r.total_quantity,
        r.dispatched_qty,
        r.received_qty,
        `${r.fulfillment_pct}%`,
        r.challan_numbers,
        r.bill_number,
        r.status,
        r.currency,
        Number(r.total_amount || 0).toFixed(2),
      ]);
    } else {
      headers = [
        'SC Code', 'Type', 'Client Name', 'Client Ref / Challan', 'Item Name', 'Size / Color', 'Unit',
        'Buyer', 'Order No', 'Style', 'Purchase No', 'In / Order Qty', 'Issued Qty', 'Produced Qty',
        'In Stock', 'Dispatched Qty', 'Received Qty', 'Balance Qty', 'PI Numbers', 'Issue Numbers',
        'Challan Numbers', 'Gate Pass Numbers', 'Bill Numbers', 'Status', 'Currency', 'Unit Price', 'Total Value',
      ];
      csvRows = activeRows.map((r) => [
        r.item_code, r.role_label, r.client_name, r.client_ref, r.item_name, r.size_color, r.unit,
        r.buyer_name, r.order_number, r.style_name, r.purchase_no, r.intake_or_order_qty,
        r.issued_qty, r.produced_qty, r.current_stock, r.dispatched_qty, r.received_qty, r.balance_qty,
        r.pi_numbers, r.issue_numbers, r.challan_numbers, r.gate_pass_numbers, r.bill_numbers,
        r.billing_status, r.currency, Number(r.unit_price || 0).toFixed(4), Number(r.total_value || 0).toFixed(2),
      ]);
    }
    const escCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const csvContent = '\uFEFF' + [headers.map(escCsv).join(','), ...csvRows.map((row) => row.map(escCsv).join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Subcontract_Report_${todayLocal()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    addToast('success', 'Subcontract CSV exported');
  }, [activeRows, viewMode, buildSubtitles, addToast]);

  const handleExportPdf = useCallback(async () => {
    if (activeRows.length === 0) return;
    const isDesktop = Boolean(window.kadal?.window);
    const exportType = viewMode === 'PIS' ? 'subcontractPis' : 'subcontract';
    const reportTitle = viewMode === 'PIS'
      ? 'Subcontract PI & Commercial Bill Summary'
      : 'Subcontract Lifecycle Report';

    if (isDesktop) {
      const res = await window.kadal.reports.exportPdf(exportType, activeRows, {
        reportTitle,
        subtitles: buildSubtitles(),
      });
      if (res?.success) addToast('success', 'Subcontract PDF exported');
      else addToast('error', res?.error || 'Export failed');
      return;
    }

    // Browser print-to-PDF sheet
    const subtitlesHtml = buildSubtitles().map((s) => `<div class="sub">${escapeHtml(s)}</div>`).join('');
    let tableHtml = '';
    if (viewMode === 'PIS') {
      tableHtml = `
        <table>
          <thead>
            <tr>
              <th>SC PI Number</th><th>PI Date</th><th>Client / Applicant</th><th>Buyer</th>
              <th class="r">Order Qty</th><th class="r">Dispatched</th><th class="r">Received</th>
              <th class="r">Recv %</th><th>Challans</th><th>Commercial Bill</th><th>Status</th><th class="r">Total Value</th>
            </tr>
          </thead>
          <tbody>
            ${activeRows.map((r) => `
              <tr>
                <td><b>${escapeHtml(r.pi_number)}</b></td>
                <td>${r.pi_date ? escapeHtml(new Date(r.pi_date).toLocaleDateString('en-GB')) : '-'}</td>
                <td>${escapeHtml(r.applicant_name || '-')}</td>
                <td>${escapeHtml(r.buyer_name || '-')}</td>
                <td class="r">${Number(r.total_quantity || 0).toLocaleString()}</td>
                <td class="r">${Number(r.dispatched_qty || 0).toLocaleString()}</td>
                <td class="r">${Number(r.received_qty || 0).toLocaleString()}</td>
                <td class="r">${Number(r.fulfillment_pct || 0)}%</td>
                <td>${escapeHtml(r.challan_numbers || '-')}</td>
                <td>${escapeHtml(r.bill_number || '-')}</td>
                <td>${escapeHtml(r.status)}</td>
                <td class="r">${r.currency === 'USD' ? '$' : '৳'}${Number(r.total_amount || 0).toFixed(2)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>`;
    } else {
      tableHtml = `
        <table>
          <thead>
            <tr>
              <th>SC Code</th><th>Type</th><th>Client / Ref</th><th>Item Name</th><th>Size/Color</th>
              <th>Order / Style / PO</th><th>Buyer</th><th class="r">In/Order</th><th class="r">Iss/Prod</th>
              <th class="r">Stock</th><th class="r">Challan</th><th class="r">Recv</th><th class="r">Balance</th>
              <th>PI / Challan / GP / Bill</th><th>Status</th><th class="r">Value</th>
            </tr>
          </thead>
          <tbody>
            ${activeRows.map((r) => `
              <tr>
                <td><b>${escapeHtml(r.item_code)}</b></td>
                <td>${escapeHtml(r.role_label)}</td>
                <td>${escapeHtml([r.client_name, r.client_ref].filter(Boolean).join(' • ') || '-')}</td>
                <td>${escapeHtml(r.item_name)}</td>
                <td>${escapeHtml(r.size_color || '-')}</td>
                <td>${escapeHtml([r.order_number, r.style_name, r.purchase_no].filter(Boolean).join(' / ') || '-')}</td>
                <td>${escapeHtml(r.buyer_name || '-')}</td>
                <td class="r">${Number(r.intake_or_order_qty || 0).toLocaleString()}</td>
                <td class="r">${Number((r.subcontract_role === 'RAW' ? r.issued_qty : r.produced_qty) || 0).toLocaleString()}</td>
                <td class="r">${Number(r.current_stock || 0).toLocaleString()}</td>
                <td class="r">${r.subcontract_role === 'RAW' ? '-' : Number(r.dispatched_qty || 0).toLocaleString()}</td>
                <td class="r">${r.subcontract_role === 'RAW' ? '-' : Number(r.received_qty || 0).toLocaleString()}</td>
                <td class="r">${Number(r.balance_qty || 0).toLocaleString()}</td>
                <td>${escapeHtml([r.pi_numbers, r.challan_numbers, r.gate_pass_numbers, r.bill_numbers].filter(Boolean).join(' | ') || '-')}</td>
                <td>${escapeHtml(r.billing_status)}</td>
                <td class="r">${Number(r.total_value || 0) > 0 ? `${r.currency === 'USD' ? '$' : '৳'}${Number(r.total_value || 0).toFixed(2)}` : '-'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>`;
    }

    const win = window.open('', '_blank', 'width=1200,height=800');
    if (!win) {
      addToast('error', 'Allow popups to print/save PDF');
      return;
    }
    win.document.write(`<!DOCTYPE html><html><head><title>${escapeHtml(reportTitle)}</title>
      <style>
        @page { size: landscape; margin: 10mm; }
        body { font-family: Arial, sans-serif; color: #111; font-size: 10px; margin: 0; }
        h1 { margin: 0; font-size: 16px; text-align: center; }
        .addr { text-align: center; font-size: 11px; color: #444; margin-bottom: 4px; }
        .title { text-align: center; font-size: 13px; font-weight: bold; margin: 4px 0; }
        .sub { text-align: center; font-size: 10px; color: #333; margin-bottom: 3px; }
        table { width: 100%; border-collapse: collapse; margin-top: 8px; }
        th, td { border: 1px solid #888; padding: 4px 5px; text-align: left; vertical-align: top; }
        th { background: #efefef; font-weight: bold; }
        .r { text-align: right; }
      </style></head><body>
      <h1>${escapeHtml(companyInfo.name)}</h1>
      <div class="addr">${escapeHtml(companyInfo.address)}</div>
      <div class="title">${escapeHtml(reportTitle)}</div>
      ${subtitlesHtml}
      ${tableHtml}
      <script>window.onload = () => { window.print(); };<\/script>
    </body></html>`);
    win.document.close();
  }, [activeRows, viewMode, buildSubtitles, companyInfo, addToast]);

  const sum = reportData.summary || {};

  const SortTh = ({ label, field, right = false }) => (
    <th
      className={`sortable ${right ? 'text-right' : ''}`}
      onClick={() => handleSort(field)}
      style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
    >
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, justifyContent: right ? 'flex-end' : 'flex-start' }}>
        <span>{label}</span>
        {sortConfig.key !== field ? (
          <ArrowUpDown size={11} style={{ opacity: 0.45 }} />
        ) : sortConfig.direction === 'asc' ? (
          <ArrowUp size={11} />
        ) : (
          <ArrowDown size={11} />
        )}
      </div>
    </th>
  );

  return (
    <div>
      {/* KPI Summary Cards */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
        gap: 12,
        marginBottom: 14,
      }}>
        <div className="card" style={{ padding: '12px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span className="text-muted" style={{ fontSize: 12, fontWeight: 600 }}>Client Raw Materials</span>
            <Package size={16} style={{ color: 'var(--warning)' }} />
          </div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{Number(sum.rawStockInHand || 0).toLocaleString()} <span style={{ fontSize: 12, fontWeight: 500 }} className="text-muted">in hand ({sum.rawItemCount || 0} items)</span></div>
          <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
            Received: <b>{Number(sum.rawReceivedQty || 0).toLocaleString()}</b> &nbsp;•&nbsp; Issued: <b>{Number(sum.rawIssuedQty || 0).toLocaleString()}</b> &nbsp;•&nbsp; WIP: <b>{Number(sum.rawWipQty || 0).toLocaleString()}</b>
          </div>
        </div>

        <div className="card" style={{ padding: '12px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span className="text-muted" style={{ fontSize: 12, fontWeight: 600 }}>Target / Produced Products</span>
            <Factory size={16} style={{ color: 'var(--accent)' }} />
          </div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{Number(sum.productOrderQty || 0).toLocaleString()} <span style={{ fontSize: 12, fontWeight: 500 }} className="text-muted">ordered ({sum.productItemCount || 0} items)</span></div>
          <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
            Produced: <b>{Number(sum.productProducedQty || 0).toLocaleString()}</b> &nbsp;•&nbsp; In Stock: <b>{Number(sum.productStockInHand || 0).toLocaleString()}</b>
          </div>
        </div>

        <div className="card" style={{ padding: '12px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span className="text-muted" style={{ fontSize: 12, fontWeight: 600 }}>Challan &amp; Recipient Receipt</span>
            <Truck size={16} style={{ color: 'var(--success)' }} />
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--success)' }}>
            {Number(sum.productReceivedQty || 0).toLocaleString()} <span style={{ fontSize: 12, fontWeight: 500 }} className="text-muted">confirmed recv</span>
          </div>
          <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
            Dispatched: <b>{Number(sum.productDispatchedQty || 0).toLocaleString()}</b> &nbsp;•&nbsp; Balance to Deliver: <b>{Number(sum.productBalanceToDeliver || 0).toLocaleString()}</b>
          </div>
        </div>

        <div className="card" style={{ padding: '12px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span className="text-muted" style={{ fontSize: 12, fontWeight: 600 }}>Subcontract PIs &amp; Bills</span>
            <Landmark size={16} style={{ color: 'var(--accent)' }} />
          </div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>
            {sum.piCount || 0} <span style={{ fontSize: 12, fontWeight: 500 }} className="text-muted">PIs ({sum.billedCount || 0} Billed, {sum.readyToBillCount || 0} Ready)</span>
          </div>
          <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
            PI Value: <b>${Number(sum.totalPiValueUSD || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</b>
            {Number(sum.totalPiValueBDT || 0) > 0 && <> &nbsp;•&nbsp; <b>৳{Number(sum.totalPiValueBDT || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</b></>}
          </div>
        </div>
      </div>

      {/* Sub-view Switcher + Export Actions */}
      <div className="card" style={{ padding: '12px 14px', marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {[
              { id: 'ALL', label: `All Subcontract Items (${(reportData.rows || []).length})` },
              { id: 'RAW', label: 'Client Raw Materials' },
              { id: 'PRODUCT', label: 'Target / Produced Products' },
              { id: 'PIS', label: `PI & Commercial Bills (${(reportData.pis || []).length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`btn btn-sm ${viewMode === tab.id ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => {
                  setViewMode(tab.id);
                  setSortConfig({ key: tab.id === 'PIS' ? 'pi_number' : 'item_code', direction: 'asc' });
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button type="button" className="btn btn-outline btn-sm" onClick={loadReport} disabled={loading}>
              <RefreshCw size={13} /> Refresh
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={handleExportExcel} disabled={activeRows.length === 0}>
              <FileSpreadsheet size={14} /> Excel
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={handleExportPdf} disabled={activeRows.length === 0}>
              <FileText size={14} /> PDF
            </button>
          </div>
        </div>

        {/* Filters */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <input
            className="form-input"
            placeholder="Search SC code, item, client, PI, challan, bill..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 240, padding: '7px 11px', fontSize: 13 }}
          />
          <SearchableSelect className="form-select" style={{ width: 170 }} value={clientName} onValueChange={setClientName}>
            <option value="">All Clients</option>
            {allClients.map((c) => <option key={c} value={c}>{c}</option>)}
          </SearchableSelect>
          <SearchableSelect className="form-select" style={{ width: 145 }} value={buyerName} onValueChange={setBuyerName}>
            <option value="">All Buyers</option>
            {(distinctValues.buyers || []).map((v) => <option key={v} value={v}>{v}</option>)}
          </SearchableSelect>
          {viewMode !== 'PIS' && (
            <>
              <SearchableSelect className="form-select" style={{ width: 145 }} value={orderNumber} onValueChange={setOrderNumber}>
                <option value="">All Orders</option>
                {(distinctValues.orders || []).map((v, i) => <option key={i} value={v}>{v}</option>)}
              </SearchableSelect>
              <SearchableSelect className="form-select" style={{ width: 155 }} value={styleName} onValueChange={setStyleName}>
                <option value="">All Styles</option>
                {(distinctValues.styles || []).map((v, i) => <option key={i} value={v}>{v}</option>)}
              </SearchableSelect>
              <SearchableSelect className="form-select" style={{ width: 145 }} value={purchaseNo} onValueChange={setPurchaseNo}>
                <option value="">All Purchase No</option>
                {(distinctValues.purchases || []).map((v, i) => <option key={i} value={v}>{v}</option>)}
              </SearchableSelect>
              <SearchableSelect className="form-select" style={{ width: 140 }} value={categoryId} onValueChange={setCategoryId}>
                <option value="">All Categories</option>
                {categoriesList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </SearchableSelect>
              <select
                className="form-select"
                value={billingStatus}
                onChange={(e) => setBillingStatus(e.target.value)}
                style={{ width: 145, padding: '7px 10px', fontSize: 13 }}
              >
                <option value="ALL">All Stage Status</option>
                <option value="CLIENT_MATERIAL">Client Raw Mat.</option>
                <option value="NO_PI">No PI Yet</option>
                <option value="PI_CREATED">PI Created</option>
                <option value="READY_TO_BILL">Ready to Bill</option>
                <option value="BILLED">Billed</option>
              </select>
            </>
          )}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <input type="date" className="form-input" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} style={{ width: 132, padding: '7px 10px', fontSize: 13 }} />
            <span className="text-muted" style={{ fontSize: 12 }}>to</span>
            <input type="date" className="form-input" value={dateTo} onChange={(e) => setDateTo(e.target.value)} style={{ width: 132, padding: '7px 10px', fontSize: 13 }} />
          </div>
          {hasFilters && (
            <button type="button" className="btn btn-outline btn-sm" onClick={resetFilters}>
              <RotateCcw size={13} /> Clear
            </button>
          )}
        </div>
      </div>

      {/* Main Data Table */}
      <div className="table-wrapper">
        {loading ? (
          <div className="loading"><div className="spinner"></div></div>
        ) : activeRows.length === 0 ? (
          <div className="empty-state">
            <Repeat size={32} style={{ opacity: 0.4, marginBottom: 8 }} />
            <h3>No Subcontract Records Found</h3>
            <p>No Subcontract items or PIs match the active filters.</p>
          </div>
        ) : viewMode === 'PIS' ? (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh label="SC PI Number" field="pi_number" />
                <SortTh label="PI Date" field="pi_date" />
                <SortTh label="Client / Applicant" field="applicant_name" />
                <SortTh label="Buyer" field="buyer_name" />
                <SortTh label="Order Qty" field="total_quantity" right />
                <SortTh label="Dispatched" field="dispatched_qty" right />
                <SortTh label="Received" field="received_qty" right />
                <SortTh label="Recv %" field="fulfillment_pct" right />
                <th>Challans</th>
                <SortTh label="Commercial Bill" field="bill_number" />
                <SortTh label="Status" field="status" />
                <SortTh label="Total Value" field="total_amount" right />
              </tr>
            </thead>
            <tbody>
              {activeRows.map((p) => (
                <tr key={p.id}>
                  <td className="text-mono fw-bold" style={{ color: 'var(--accent)', fontSize: 12 }}>{p.pi_number}</td>
                  <td style={{ fontSize: 12 }}>{p.pi_date ? new Date(p.pi_date).toLocaleDateString('en-GB') : '-'}</td>
                  <td style={{ fontWeight: 600 }}>{p.applicant_name || '-'}</td>
                  <td>{p.buyer_name || '-'}</td>
                  <td className="text-right text-mono">{Number(p.total_quantity || 0).toLocaleString()}</td>
                  <td className="text-right text-mono">{Number(p.dispatched_qty || 0).toLocaleString()}</td>
                  <td className="text-right text-mono fw-bold" style={{ color: 'var(--success)' }}>{Number(p.received_qty || 0).toLocaleString()}</td>
                  <td className="text-right text-mono">{Number(p.fulfillment_pct || 0)}%</td>
                  <td style={{ fontSize: 11 }}>{p.challan_numbers || '-'}</td>
                  <td className="text-mono" style={{ fontSize: 12 }}>{p.bill_number || '-'}</td>
                  <td><span className={`badge ${statusBadgeClass(p.status)}`}>{p.status}</span></td>
                  <td className="text-right text-mono fw-bold">
                    {p.currency === 'USD' ? '$' : '৳'}{Number(p.total_amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ fontWeight: 700, background: 'var(--card-bg)' }}>
                <td colSpan={4} className="text-right">TOTAL ({activeRows.length} PIs):</td>
                <td className="text-right text-mono">{activeRows.reduce((s, r) => s + (Number(r.total_quantity) || 0), 0).toLocaleString()}</td>
                <td className="text-right text-mono">{activeRows.reduce((s, r) => s + (Number(r.dispatched_qty) || 0), 0).toLocaleString()}</td>
                <td className="text-right text-mono" style={{ color: 'var(--success)' }}>{activeRows.reduce((s, r) => s + (Number(r.received_qty) || 0), 0).toLocaleString()}</td>
                <td></td>
                <td colSpan={3}></td>
                <td className="text-right text-mono">
                  {activeRows.some((r) => r.currency === 'USD') && (
                    <div>${activeRows.filter((r) => r.currency === 'USD').reduce((s, r) => s + (Number(r.total_amount) || 0), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                  )}
                  {activeRows.some((r) => r.currency !== 'USD') && (
                    <div>৳{activeRows.filter((r) => r.currency !== 'USD').reduce((s, r) => s + (Number(r.total_amount) || 0), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh label="SC Code" field="item_code" />
                <SortTh label="Type" field="subcontract_role" />
                <SortTh label="Client & Ref" field="client_name" />
                <SortTh label="Item Details" field="item_name" />
                <SortTh label="Order / Style / PO" field="order_number" />
                <SortTh label="Buyer" field="buyer_name" />
                <SortTh label="In / Order" field="intake_or_order_qty" right />
                <SortTh label="Iss / Prod" field="produced_qty" right />
                <SortTh label="In Stock" field="current_stock" right />
                <SortTh label="Challan" field="dispatched_qty" right />
                <SortTh label="Recv Qty" field="received_qty" right />
                <SortTh label="Balance" field="balance_qty" right />
                <th>PI / Challan / GP / Bill</th>
                <SortTh label="Status" field="billing_status" />
                <SortTh label="Value" field="total_value" right />
              </tr>
            </thead>
            <tbody>
              {activeRows.map((r) => {
                const isRaw = r.subcontract_role === 'RAW';
                return (
                  <tr key={r.id}>
                    <td className="text-mono fw-bold" style={{ color: 'var(--accent)', fontSize: 12, whiteSpace: 'nowrap' }}>
                      {r.item_code}
                    </td>
                    <td>
                      <span className={`badge ${isRaw ? 'badge-warning' : 'badge-info'}`} style={{ whiteSpace: 'nowrap' }}>
                        {r.role_label}
                      </span>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <div style={{ fontWeight: 600 }}>{r.client_name || '-'}</div>
                      {r.client_ref && <div className="text-mono text-muted" style={{ fontSize: 11 }}>Ref: {r.client_ref}</div>}
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{r.item_name}</div>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        {[r.category_name, r.size_color, r.unit].filter(Boolean).join(' • ')}
                      </div>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <div className="text-mono">{r.order_number || '-'}</div>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        {[r.style_name, r.purchase_no].filter(Boolean).join(' • ') || '-'}
                      </div>
                    </td>
                    <td style={{ fontSize: 12 }}>{r.buyer_name || '-'}</td>
                    <td className="text-right text-mono fw-bold">{Number(r.intake_or_order_qty || 0).toLocaleString()}</td>
                    <td className="text-right text-mono">
                      {isRaw ? (
                        <span title={`Issued: ${r.issued_qty} | Consumed: ${r.consumed_qty} | WIP: ${r.wip_qty}`}>
                          {Number(r.issued_qty || 0).toLocaleString()}
                          {r.wip_qty > 0 && <div style={{ fontSize: 10, color: 'var(--warning)' }}>WIP: {r.wip_qty}</div>}
                        </span>
                      ) : (
                        <span>{Number(r.produced_qty || 0).toLocaleString()}</span>
                      )}
                    </td>
                    <td className="text-right text-mono fw-bold" style={{ color: r.current_stock > 0 ? 'var(--success)' : undefined }}>
                      {Number(r.current_stock || 0).toLocaleString()}
                    </td>
                    <td className="text-right text-mono">
                      {isRaw ? '-' : Number(r.dispatched_qty || 0).toLocaleString()}
                    </td>
                    <td className="text-right text-mono fw-bold" style={{ color: !isRaw && r.received_qty > 0 ? 'var(--success)' : undefined }}>
                      {isRaw ? '-' : Number(r.received_qty || 0).toLocaleString()}
                    </td>
                    <td className="text-right text-mono">
                      {Number(r.balance_qty || 0).toLocaleString()}
                    </td>
                    <td style={{ fontSize: 11, maxWidth: 210 }}>
                      {r.pi_numbers && <div><span className="text-muted">PI:</span> <span className="text-mono">{r.pi_numbers}</span></div>}
                      {r.issue_numbers && <div><span className="text-muted">Iss:</span> <span className="text-mono">{r.issue_numbers}</span></div>}
                      {r.challan_numbers && <div><span className="text-muted">Ch:</span> <span className="text-mono">{r.challan_numbers}</span></div>}
                      {r.gate_pass_numbers && <div><span className="text-muted">GP:</span> <span className="text-mono">{r.gate_pass_numbers}</span></div>}
                      {r.bill_numbers && <div><span className="text-muted">Bill:</span> <span className="text-mono fw-bold" style={{ color: 'var(--success)' }}>{r.bill_numbers}</span></div>}
                      {!r.pi_numbers && !r.issue_numbers && !r.challan_numbers && !r.gate_pass_numbers && !r.bill_numbers && <span className="text-muted">-</span>}
                    </td>
                    <td>
                      <span className={`badge ${statusBadgeClass(r.billing_code)}`} style={{ whiteSpace: 'nowrap' }}>
                        {r.billing_status}
                      </span>
                    </td>
                    <td className="text-right text-mono fw-bold" style={{ whiteSpace: 'nowrap' }}>
                      {Number(r.total_value || 0) > 0
                        ? `${r.currency === 'USD' ? '$' : '৳'}${Number(r.total_value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : '-'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr style={{ fontWeight: 700, background: 'var(--card-bg)' }}>
                <td colSpan={6} className="text-right">TOTAL ({activeRows.length} items):</td>
                <td className="text-right text-mono">{activeRows.reduce((s, r) => s + (Number(r.intake_or_order_qty) || 0), 0).toLocaleString()}</td>
                <td className="text-right text-mono">
                  {activeRows.reduce((s, r) => s + (r.subcontract_role === 'RAW' ? (Number(r.issued_qty) || 0) : (Number(r.produced_qty) || 0)), 0).toLocaleString()}
                </td>
                <td className="text-right text-mono">{activeRows.reduce((s, r) => s + (Number(r.current_stock) || 0), 0).toLocaleString()}</td>
                <td className="text-right text-mono">{activeRows.reduce((s, r) => s + (Number(r.dispatched_qty) || 0), 0).toLocaleString()}</td>
                <td className="text-right text-mono">{activeRows.reduce((s, r) => s + (Number(r.received_qty) || 0), 0).toLocaleString()}</td>
                <td className="text-right text-mono">{activeRows.reduce((s, r) => s + (Number(r.balance_qty) || 0), 0).toLocaleString()}</td>
                <td colSpan={2}></td>
                <td className="text-right text-mono">
                  {activeRows.some((r) => r.currency === 'USD' && Number(r.total_value) > 0) && (
                    <div>${activeRows.filter((r) => r.currency === 'USD').reduce((s, r) => s + (Number(r.total_value) || 0), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                  )}
                  {activeRows.some((r) => r.currency !== 'USD' && Number(r.total_value) > 0) && (
                    <div>৳{activeRows.filter((r) => r.currency !== 'USD').reduce((s, r) => s + (Number(r.total_value) || 0), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </div>
    </div>
  );
}
