/**
 * Shared Subcontract Report aggregator for Desktop (Cloud Supabase + Local SQLite) and Web.
 * Aggregates the complete 8-stage Subcontract lifecycle:
 * Client Raw Materials -> PI -> Factory Issue -> Produced Product -> Challan -> Recipient Receipt -> Gate Pass -> Commercial Bill.
 */
import {
  isSubcontractItem,
  isSubcontractPi,
  isSubcontractChallan,
  isSubcontractIssue,
  isSubcontractGatePass,
  normalizeItemSubcontract,
  stripSubcontractTags,
} from './subcontract-utils.mjs';

function toDayStart(d) {
  if (!d) return null;
  const s = String(d).trim();
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : new Date(s);
}

function toDayEnd(d) {
  if (!d) return null;
  const s = String(d).trim();
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T23:59:59.999`) : new Date(s);
}

function inDateWindow(val, start, end) {
  if (!start && !end) return true;
  if (!val) return false;
  const dt = new Date(val);
  if (isNaN(dt.getTime())) return false;
  if (start && dt < start) return false;
  if (end && dt > end) return false;
  return true;
}

function parseJsonIds(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(Number).filter(Boolean);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const arr = JSON.parse(trimmed);
        if (Array.isArray(arr)) return arr.map(Number).filter(Boolean);
      } catch (e) {}
    }
    return trimmed.split(',').map((x) => Number(x.trim())).filter(Boolean);
  }
  return [];
}

export function buildSubcontractReportData(dataset = {}, filters = {}) {
  const {
    items: rawItems = [],
    transactions = [],
    issues = [],
    issueItems = [],
    productions = [],
    pis = [],
    piItems = [],
    challans = [],
    challanItems = [],
    gatePasses = [],
  } = dataset;

  const startDt = toDayStart(filters.dateFrom);
  const endDt = toDayEnd(filters.dateTo);
  const hasDateFilter = Boolean(startDt || endDt);

  // 1. Subcontract Items
  const scItems = (rawItems || [])
    .filter((it) => it && it.is_active !== false && it.is_active !== 0 && isSubcontractItem(it))
    .map((it) => normalizeItemSubcontract({
      ...it,
      category_name: it.category_name || it.categories?.name || '',
    }));
  const scItemIdSet = new Set(scItems.map((it) => Number(it.id)));

  // 2. Stock Transactions per Subcontract item
  const txByItem = new Map();
  for (const tx of transactions || []) {
    const itemId = Number(tx.item_id);
    if (!scItemIdSet.has(itemId)) continue;
    if (hasDateFilter && !inDateWindow(tx.created_at, startDt, endDt)) continue;
    if (!txByItem.has(itemId)) {
      txByItem.set(itemId, { inQty: 0, outQty: 0, lastInDate: null, hasActivity: false });
    }
    const entry = txByItem.get(itemId);
    const qty = Number(tx.quantity) || 0;
    entry.hasActivity = true;
    if (tx.type === 'IN') {
      entry.inQty += qty;
      if (!entry.lastInDate || new Date(tx.created_at) > new Date(entry.lastInDate)) {
        entry.lastInDate = tx.created_at;
      }
    } else if (tx.type === 'OUT') {
      entry.outQty += qty;
    }
  }

  // 3. Factory Issues & WIP
  const issueMap = new Map();
  for (const iss of issues || []) {
    issueMap.set(Number(iss.id), iss);
  }

  const issueStatsByItem = new Map();
  for (const ii of issueItems || []) {
    const iss = ii.issues || issueMap.get(Number(ii.issue_id)) || {};
    const itemId = Number(ii.item_id);
    if (!isSubcontractIssue(iss) && !scItemIdSet.has(itemId)) continue;
    const issDate = iss.issue_date || iss.created_at || ii.created_at;
    if (hasDateFilter && !inDateWindow(issDate, startDt, endDt)) continue;

    if (!issueStatsByItem.has(itemId)) {
      issueStatsByItem.set(itemId, {
        issuedQty: 0,
        consumedQty: 0,
        returnedQty: 0,
        damagedQty: 0,
        wipQty: 0,
        issueNumbers: new Set(),
      });
    }
    const st = issueStatsByItem.get(itemId);
    const issued = Number(ii.quantity) || 0;
    const consumed = Number(ii.consumed_quantity) || 0;
    const returned = Number(ii.returned_quantity) || 0;
    const damaged = (Number(ii.damage_quantity) || 0) + (Number(ii.rejected_quantity) || 0);
    const wip = Math.max(0, issued - consumed - returned - damaged);

    st.issuedQty += issued;
    st.consumedQty += consumed;
    st.returnedQty += returned;
    st.damagedQty += damaged;
    st.wipQty += wip;
    if (iss.issue_id) st.issueNumbers.add(iss.issue_id);
  }

  // 4. Production batches per target product
  const prodStatsByItem = new Map();
  for (const pr of productions || []) {
    const iss = pr.issues || issueMap.get(Number(pr.issue_id)) || {};
    const itemId = Number(pr.product_item_id);
    if (!isSubcontractIssue(iss) && !scItemIdSet.has(itemId)) continue;
    if (hasDateFilter && !inDateWindow(pr.created_at, startDt, endDt)) continue;

    if (!prodStatsByItem.has(itemId)) {
      prodStatsByItem.set(itemId, { producedQty: 0, wastageQty: 0, issueNumbers: new Set() });
    }
    const st = prodStatsByItem.get(itemId);
    st.producedQty += Number(pr.production_quantity) || 0;
    st.wastageQty += Number(pr.wastage_quantity) || 0;
    if (iss.issue_id) st.issueNumbers.add(iss.issue_id);
  }

  // 5. Gate Passes mapped by Challan ID / Challan Number
  const gpByChallanId = new Map();
  const gpByChallanNo = new Map();
  for (const gp of gatePasses || []) {
    if (!isSubcontractGatePass(gp)) continue;
    const gpNo = gp.gate_pass_number || gp.gp_number;
    if (!gpNo) continue;
    for (const cid of parseJsonIds(gp.challan_ids)) {
      if (!gpByChallanId.has(cid)) gpByChallanId.set(cid, new Set());
      gpByChallanId.get(cid).add(gpNo);
    }
    if (gp.challan_numbers) {
      String(gp.challan_numbers)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((cno) => {
          if (!gpByChallanNo.has(cno)) gpByChallanNo.set(cno, new Set());
          gpByChallanNo.get(cno).add(gpNo);
        });
    }
  }

  // Pre-map proforma_invoice_items.id -> pi_id so multi-PI challans credit each line item to its own PI
  const piIdByPiItemId = new Map();
  for (const pit of piItems || []) {
    if (pit.id && pit.pi_id) piIdByPiItemId.set(Number(pit.id), Number(pit.pi_id));
  }

  // 6. Active Subcontract Challans & Recipient Receipts
  const challanMap = new Map();
  for (const ch of challans || []) {
    challanMap.set(Number(ch.id), ch);
  }

  const challanStatsByItem = new Map();
  const challanTotalsByPiId = new Map();

  for (const ci of challanItems || []) {
    const ch = ci.challans || challanMap.get(Number(ci.challan_id)) || {};
    if (!ch || ch.status !== 'ACTIVE') continue;
    const itemId = Number(ci.item_id);
    if (!isSubcontractChallan(ch) && !scItemIdSet.has(itemId)) continue;
    if (hasDateFilter && !inDateWindow(ch.challan_date || ch.created_at, startDt, endDt)) continue;

    const disp = Number(ci.quantity) || 0;
    const hasExplicitRecv = ci.received_quantity !== null && ci.received_quantity !== undefined;
    const recv = hasExplicitRecv
      ? (Number(ci.received_quantity) || 0)
      : (ch.received_status === 'RECEIVED' ? disp : 0);

    if (!challanStatsByItem.has(itemId)) {
      challanStatsByItem.set(itemId, {
        dispatchedQty: 0,
        receivedQty: 0,
        challanNumbers: new Set(),
        gatePassNumbers: new Set(),
        receivers: new Set(),
      });
    }
    const st = challanStatsByItem.get(itemId);
    st.dispatchedQty += disp;
    st.receivedQty += recv;
    if (ch.challan_number) st.challanNumbers.add(ch.challan_number);
    if (ch.receiver_name) st.receivers.add(ch.receiver_name);

    const cid = Number(ch.id || ci.challan_id);
    if (gpByChallanId.has(cid)) {
      gpByChallanId.get(cid).forEach((g) => st.gatePassNumbers.add(g));
    }
    if (ch.challan_number && gpByChallanNo.has(ch.challan_number)) {
      gpByChallanNo.get(ch.challan_number).forEach((g) => st.gatePassNumbers.add(g));
    }

    const ownerPiId = (ci.pi_item_id && piIdByPiItemId.get(Number(ci.pi_item_id))) || (ch.pi_id ? Number(ch.pi_id) : 0);
    if (ownerPiId) {
      const pid = Number(ownerPiId);
      if (!challanTotalsByPiId.has(pid)) {
        challanTotalsByPiId.set(pid, { dispatchedQty: 0, receivedQty: 0, challanNumbers: new Set() });
      }
      const pst = challanTotalsByPiId.get(pid);
      pst.dispatchedQty += disp;
      pst.receivedQty += recv;
      if (ch.challan_number) pst.challanNumbers.add(ch.challan_number);
    }
  }

  // 7. Subcontract PIs & Commercial Bills
  const scPis = (pis || []).filter((p) => p && p.status !== 'CANCELLED' && isSubcontractPi(p));
  const scPiMap = new Map();
  for (const p of scPis) {
    scPiMap.set(Number(p.id), p);
  }

  // Build lookup fallback by purchase_no + order_number + style_name + size for PI items missing item_id
  const scItemByComposite = new Map();
  for (const it of scItems) {
    const key = [it.purchase_no, it.order_number, it.style_name, it.size, it.name]
      .map((v) => String(v || '').trim().toUpperCase())
      .join('|');
    if (!scItemByComposite.has(key)) scItemByComposite.set(key, it.id);
  }

  const piStatsByItem = new Map();
  const piOrderTotals = new Map();

  for (const pit of piItems || []) {
    const pid = Number(pit.pi_id);
    const parentPi = scPiMap.get(pid);
    if (!parentPi) continue;
    if (hasDateFilter && !inDateWindow(parentPi.pi_date || parentPi.created_at, startDt, endDt)) continue;

    let itemId = Number(pit.item_id) || 0;
    if (!itemId) {
      const fallbackKey = [pit.purchase_no, pit.order_number || pit.po_style_no, pit.style_name, pit.size, pit.description]
        .map((v) => String(v || '').trim().toUpperCase())
        .join('|');
      itemId = Number(scItemByComposite.get(fallbackKey)) || 0;
    }

    const qty = Number(pit.quantity) || 0;
    const uPrice = Number(pit.unit_price) || 0;
    const amt = Number(pit.total_price) || (qty * uPrice);
    piOrderTotals.set(pid, (piOrderTotals.get(pid) || 0) + qty);

    if (!itemId) continue;
    if (!piStatsByItem.has(itemId)) {
      piStatsByItem.set(itemId, {
        piQty: 0,
        piAmount: 0,
        unitPrice: 0,
        currency: parentPi.currency || 'USD',
        piNumbers: new Set(),
        billNumbers: new Set(),
        applicants: new Set(),
        hasBilled: false,
        hasUnbilled: false,
      });
    }
    const pst = piStatsByItem.get(itemId);
    pst.piQty += qty;
    pst.piAmount += amt;
    if (uPrice > 0) pst.unitPrice = uPrice;
    if (parentPi.currency) pst.currency = parentPi.currency;
    if (parentPi.pi_number) pst.piNumbers.add(parentPi.pi_number);
    if (parentPi.bill_number) pst.billNumbers.add(parentPi.bill_number);
    if (parentPi.applicant_name) pst.applicants.add(parentPi.applicant_name);
    if (parentPi.status === 'BILLED' || parentPi.bill_number) pst.hasBilled = true;
    else pst.hasUnbilled = true;
  }

  // Also backfill order_number -> client_name so Client Raw Materials on the same order inherit client name if blank
  const clientByOrder = new Map();
  for (const it of scItems) {
    const pst = piStatsByItem.get(Number(it.id));
    const derivedClient = it.subcontract_client || it.client_name || (pst ? Array.from(pst.applicants)[0] : '') || '';
    if (derivedClient && it.order_number && !clientByOrder.has(it.order_number)) {
      clientByOrder.set(it.order_number, derivedClient);
    }
  }

  // 8. Build Item Lifecycle Rows
  const allClientsSet = new Set();
  let rows = scItems.map((it) => {
    const id = Number(it.id);
    const isRaw = it.subcontract_role === 'RAW';
    const tx = txByItem.get(id) || { inQty: 0, outQty: 0, lastInDate: null, hasActivity: false };
    const iss = issueStatsByItem.get(id) || { issuedQty: 0, consumedQty: 0, returnedQty: 0, damagedQty: 0, wipQty: 0, issueNumbers: new Set() };
    const prd = prodStatsByItem.get(id) || { producedQty: 0, wastageQty: 0, issueNumbers: new Set() };
    const ch = challanStatsByItem.get(id) || { dispatchedQty: 0, receivedQty: 0, challanNumbers: new Set(), gatePassNumbers: new Set(), receivers: new Set() };
    const pi = piStatsByItem.get(id) || null;

    const currentStock = Number(it.current_stock) || 0;
    const openingStock = Number(it.opening_stock) || 0;

    const clientName =
      it.subcontract_client ||
      it.client_name ||
      (pi ? Array.from(pi.applicants)[0] : '') ||
      Array.from(ch.receivers)[0] ||
      (it.order_number ? clientByOrder.get(it.order_number) : '') ||
      '';
    if (clientName) allClientsSet.add(clientName);

    const clientRef = it.subcontract_ref || it.client_ref || it.purchase_no || '';

    // Intake / Order Qty
    const rawTotalReceived = hasDateFilter
      ? tx.inQty
      : Math.max(tx.inQty, openingStock, currentStock + iss.issuedQty - iss.returnedQty);
    const productOrderQty = (pi ? pi.piQty : 0) || Number(it.order_quantity) || 0;
    const intakeOrOrderQty = isRaw ? rawTotalReceived : productOrderQty;

    // Balance
    const balanceQty = isRaw
      ? currentStock
      : Math.max(0, productOrderQty - ch.dispatchedQty);
    const pendingReceiptQty = isRaw ? 0 : Math.max(0, ch.dispatchedQty - ch.receivedQty);

    // Billing Status
    let billingStatus = 'CLIENT MATERIAL';
    let billingCode = 'CLIENT_MATERIAL';
    if (!isRaw) {
      if (pi?.hasBilled && !pi?.hasUnbilled) {
        billingStatus = 'BILLED';
        billingCode = 'BILLED';
      } else if (pi && productOrderQty > 0 && ch.receivedQty >= productOrderQty) {
        billingStatus = 'READY TO BILL';
        billingCode = 'READY_TO_BILL';
      } else if (pi) {
        billingStatus = 'PI CREATED';
        billingCode = 'PI_CREATED';
      } else {
        billingStatus = 'NO PI';
        billingCode = 'NO_PI';
      }
    }

    const effectiveUnitPrice = (pi && pi.unitPrice > 0) ? pi.unitPrice : (Number(it.unit_price) || 0);
    const effectiveCurrency = (pi && pi.currency) ? pi.currency : (it.currency || 'USD');
    const totalValue = isRaw
      ? currentStock * effectiveUnitPrice
      : (pi && pi.piAmount > 0 ? pi.piAmount : productOrderQty * effectiveUnitPrice);

    const combinedIssues = new Set([
      ...Array.from(iss.issueNumbers),
      ...Array.from(prd.issueNumbers),
    ]);

    const hadPeriodActivity =
      tx.hasActivity ||
      iss.issuedQty > 0 ||
      prd.producedQty > 0 ||
      ch.dispatchedQty > 0 ||
      Boolean(pi) ||
      inDateWindow(it.created_at, startDt, endDt);

    return {
      id,
      item_code: it.item_code || '',
      subcontract_role: isRaw ? 'RAW' : 'PRODUCT',
      role_label: isRaw ? 'Client Raw Mat.' : 'Target Product',
      client_name: clientName,
      client_ref: clientRef,
      item_name: it.name || '',
      category_id: it.category_id,
      category_name: it.category_name || '',
      size: it.size || '',
      color: it.color || '',
      size_color: [it.size, it.color].filter(Boolean).join(' / '),
      unit: (it.unit || 'PCS').toUpperCase(),
      buyer_name: it.buyer_name || '',
      order_number: it.order_number || '',
      style_name: it.style_name || '',
      purchase_no: it.purchase_no || '',
      intake_or_order_qty: intakeOrOrderQty,
      stock_in_qty: tx.inQty,
      issued_qty: iss.issuedQty,
      consumed_qty: iss.consumedQty,
      returned_qty: iss.returnedQty,
      wip_qty: iss.wipQty,
      produced_qty: prd.producedQty,
      wastage_qty: isRaw ? iss.damagedQty : prd.wastageQty,
      current_stock: currentStock,
      dispatched_qty: ch.dispatchedQty,
      received_qty: ch.receivedQty,
      pending_receipt_qty: pendingReceiptQty,
      balance_qty: balanceQty,
      pi_numbers: pi ? Array.from(pi.piNumbers).join(', ') : '',
      issue_numbers: Array.from(combinedIssues).join(', '),
      challan_numbers: Array.from(ch.challanNumbers).join(', '),
      gate_pass_numbers: Array.from(ch.gatePassNumbers).join(', '),
      bill_numbers: pi ? Array.from(pi.billNumbers).join(', ') : '',
      billing_status: billingStatus,
      billing_code: billingCode,
      unit_price: effectiveUnitPrice,
      currency: effectiveCurrency,
      total_value: totalValue,
      last_in_date: tx.lastInDate || it.created_at || null,
      notes: stripSubcontractTags(it.notes) || '',
      _hadPeriodActivity: hadPeriodActivity,
    };
  });

  // 9. Apply Filters
  if (hasDateFilter) {
    rows = rows.filter((r) => r._hadPeriodActivity);
  }
  if (filters.role && filters.role !== 'ALL') {
    rows = rows.filter((r) => r.subcontract_role === filters.role);
  }
  if (filters.billingStatus && filters.billingStatus !== 'ALL') {
    rows = rows.filter((r) => r.billing_code === filters.billingStatus);
  }
  if (filters.clientName) {
    const cNeedle = String(filters.clientName).trim().toLowerCase();
    rows = rows.filter((r) => (r.client_name || '').toLowerCase().includes(cNeedle));
  }
  if (filters.buyerName) {
    rows = rows.filter((r) => r.buyer_name === filters.buyerName);
  }
  if (filters.styleName) {
    rows = rows.filter((r) => r.style_name === filters.styleName);
  }
  if (filters.orderNumber) {
    rows = rows.filter((r) => r.order_number === filters.orderNumber);
  }
  if (filters.purchaseNo) {
    rows = rows.filter((r) => r.purchase_no === filters.purchaseNo);
  }
  if (filters.categoryId) {
    rows = rows.filter((r) => String(r.category_id) === String(filters.categoryId));
  }
  if (filters.search) {
    const q = String(filters.search).trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) =>
        [
          r.item_code,
          r.item_name,
          r.client_name,
          r.client_ref,
          r.buyer_name,
          r.order_number,
          r.style_name,
          r.purchase_no,
          r.pi_numbers,
          r.issue_numbers,
          r.challan_numbers,
          r.gate_pass_numbers,
          r.bill_numbers,
        ].some((val) => String(val || '').toLowerCase().includes(q))
      );
    }
  }

  // Sort cleanly by SC code ascending (natural number sort: SC-0001, SC-0002, ..., SC-0012)
  rows.sort((a, b) =>
    String(a.item_code || '').localeCompare(String(b.item_code || ''), undefined, { numeric: true, sensitivity: 'base' })
  );

  // 10. Build Subcontract PI / Commercial Bill summary list
  let piSummaryRows = scPis
    .filter((p) => !hasDateFilter || inDateWindow(p.pi_date || p.created_at, startDt, endDt))
    .map((p) => {
      const pid = Number(p.id);
      const totalQty = piOrderTotals.get(pid) || 0;
      const chSt = challanTotalsByPiId.get(pid) || { dispatchedQty: 0, receivedQty: 0, challanNumbers: new Set() };
      const isBilled = p.status === 'BILLED' || Boolean(p.bill_number);
      const isReady = !isBilled && totalQty > 0 && chSt.receivedQty >= totalQty;
      const pct = totalQty > 0 ? Math.min(100, Math.round((chSt.receivedQty / totalQty) * 100)) : 0;
      if (p.applicant_name) allClientsSet.add(p.applicant_name);
      return {
        id: pid,
        pi_number: p.pi_number || '',
        pi_date: p.pi_date || p.created_at || null,
        applicant_name: p.applicant_name || '',
        buyer_name: p.buyer_name || '',
        total_quantity: totalQty,
        dispatched_qty: chSt.dispatchedQty,
        received_qty: chSt.receivedQty,
        fulfillment_pct: pct,
        currency: p.currency || 'USD',
        total_amount: Number(p.total_amount) || 0,
        status: isBilled ? 'BILLED' : isReady ? 'READY TO BILL' : (p.status || 'ACTIVE'),
        bill_number: p.bill_number || '',
        bill_date: p.bill_date || null,
        challan_numbers: p.challan_numbers || Array.from(chSt.challanNumbers).join(', '),
      };
    });

  if (filters.clientName) {
    const cNeedle = String(filters.clientName).trim().toLowerCase();
    piSummaryRows = piSummaryRows.filter((p) => (p.applicant_name || '').toLowerCase().includes(cNeedle));
  }
  if (filters.buyerName) {
    piSummaryRows = piSummaryRows.filter((p) => p.buyer_name === filters.buyerName);
  }
  if (filters.search) {
    const q = String(filters.search).trim().toLowerCase();
    if (q) {
      piSummaryRows = piSummaryRows.filter((p) =>
        [p.pi_number, p.applicant_name, p.buyer_name, p.bill_number, p.challan_numbers]
          .some((v) => String(v || '').toLowerCase().includes(q))
      );
    }
  }

  // 11. Summary KPIs
  const rawRows = rows.filter((r) => r.subcontract_role === 'RAW');
  const prodRows = rows.filter((r) => r.subcontract_role === 'PRODUCT');

  const summary = {
    totalItems: rows.length,
    rawItemCount: rawRows.length,
    productItemCount: prodRows.length,
    rawReceivedQty: rawRows.reduce((s, r) => s + (r.intake_or_order_qty || 0), 0),
    rawIssuedQty: rawRows.reduce((s, r) => s + (r.issued_qty || 0), 0),
    rawConsumedQty: rawRows.reduce((s, r) => s + (r.consumed_qty || 0), 0),
    rawWipQty: rawRows.reduce((s, r) => s + (r.wip_qty || 0), 0),
    rawStockInHand: rawRows.reduce((s, r) => s + (r.current_stock || 0), 0),
    productOrderQty: prodRows.reduce((s, r) => s + (r.intake_or_order_qty || 0), 0),
    productProducedQty: prodRows.reduce((s, r) => s + (r.produced_qty || 0), 0),
    productStockInHand: prodRows.reduce((s, r) => s + (r.current_stock || 0), 0),
    productDispatchedQty: prodRows.reduce((s, r) => s + (r.dispatched_qty || 0), 0),
    productReceivedQty: prodRows.reduce((s, r) => s + (r.received_qty || 0), 0),
    productBalanceToDeliver: prodRows.reduce((s, r) => s + (r.balance_qty || 0), 0),
    piCount: piSummaryRows.length,
    readyToBillCount: piSummaryRows.filter((p) => p.status === 'READY TO BILL').length,
    billedCount: piSummaryRows.filter((p) => p.status === 'BILLED').length,
    totalPiValueUSD: piSummaryRows.filter((p) => p.currency === 'USD').reduce((s, p) => s + p.total_amount, 0),
    totalPiValueBDT: piSummaryRows.filter((p) => p.currency !== 'USD').reduce((s, p) => s + p.total_amount, 0),
    totalBilledUSD: piSummaryRows.filter((p) => p.status === 'BILLED' && p.currency === 'USD').reduce((s, p) => s + p.total_amount, 0),
    totalBilledBDT: piSummaryRows.filter((p) => p.status === 'BILLED' && p.currency !== 'USD').reduce((s, p) => s + p.total_amount, 0),
  };

  return {
    rows,
    pis: piSummaryRows,
    clients: Array.from(allClientsSet).sort(),
    summary,
    generatedAt: new Date().toISOString(),
  };
}

export async function fetchSubcontractReportSupabase(supabase, filters = {}, fetchAllFn) {
  const [
    items,
    issues,
    issueItems,
    productions,
    pis,
    piItems,
    challans,
    challanItems,
    gatePasses,
  ] = await Promise.all([
    fetchAllFn(
      supabase
        .from('items')
        .select('*, categories(name)')
        .eq('is_active', true)
        .or('item_code.ilike.SC-%,notes.ilike.%[SUBCONTRACT]%')
        .order('id', { ascending: true })
    ),
    fetchAllFn(
      supabase
        .from('issues')
        .select('id, issue_id, issue_type, recipient_name, issue_date, status, remarks, created_at')
        .order('id', { ascending: true })
    ),
    fetchAllFn(
      supabase
        .from('issue_items')
        .select('*')
        .order('id', { ascending: true })
    ),
    fetchAllFn(
      supabase
        .from('factory_production')
        .select('id, issue_id, product_item_id, product_name, production_quantity, wastage_quantity, created_at')
        .order('id', { ascending: true })
    ),
    fetchAllFn(
      supabase
        .from('proforma_invoices')
        .select('*')
        .or('pi_number.ilike.SC/%,bill_number.ilike.SC-%,notes.ilike.%[SUBCONTRACT]%')
        .order('id', { ascending: false })
    ),
    fetchAllFn(
      supabase
        .from('proforma_invoice_items')
        .select('*')
        .order('id', { ascending: true })
    ),
    fetchAllFn(
      supabase
        .from('challans')
        .select('*')
        .order('id', { ascending: false })
    ),
    fetchAllFn(
      supabase
        .from('challan_items')
        .select('*')
        .order('id', { ascending: true })
    ),
    fetchAllFn(
      supabase
        .from('gate_passes')
        .select('*')
        .ilike('gate_pass_number', 'SC-%')
        .order('id', { ascending: false })
    ),
  ]);

  // Fetch stock transactions specifically for Subcontract item IDs in batches
  const scIds = (items || []).map((i) => Number(i.id)).filter(Boolean);
  let transactions = [];
  const batchSize = 200;
  for (let i = 0; i < scIds.length; i += batchSize) {
    const chunk = scIds.slice(i, i + batchSize);
    const chunkTxs = await fetchAllFn(
      supabase
        .from('stock_transactions')
        .select('id, item_id, type, quantity, created_at, reference, notes')
        .in('item_id', chunk)
        .order('created_at', { ascending: true })
    );
    transactions = transactions.concat(chunkTxs || []);
  }

  return buildSubcontractReportData(
    {
      items,
      transactions,
      issues,
      issueItems,
      productions,
      pis,
      piItems,
      challans,
      challanItems,
      gatePasses,
    },
    filters
  );
}
