const { dbPrepare, dbTransaction, getSupabase, isCloudEnabled } = require('../connection');
const { dayStartIso, dayEndIso, dayStartSql, dayEndSql, inLocalRange } = require('../../utils/date-range');
const { numberToCurrencyWords } = require('../../utils/number-to-words');
const {
  isSubcontractPi,
  encodeSubcontractText,
  stripSubcontractTags,
  matchesScope,
} = require('../../../shared/subcontract-utils');
const {
  computePiFulfillment,
  fetchCandidateChallanItemsForPisCloud,
} = require('../../../shared/multi-pi-reconciliation');
const { fetchAllRows } = require('../../utils/cloud-fetch');

// Statuses the app sets by itself from challan deliveries
const DELIVERY_STATUSES = ['IN_PRODUCTION', 'PARTIALLY_DELIVERED', 'DELIVERED'];

/** Turn a refused cloud write into a message the user can act on. */
function cloudWriteError(error) {
  if (error?.code === '23514' && /status/i.test(error.message || '')) {
    return new Error('The cloud database does not accept this PI status yet. Run supabase_fix_2026_12.sql in Supabase, then try again.');
  }
  const err = new Error(`Not saved to the cloud: ${error?.message || 'unknown error'}`);
  err.code = error?.code;
  return err;
}

function fetchCandidateChallanItemsSqlite(piItems = []) {
  const piItemIds = [...new Set((piItems || []).map(p => Number(p.id)).filter(Boolean))];
  const invItemIds = [...new Set((piItems || []).map(p => Number(p.item_id)).filter(Boolean))];
  if (piItemIds.length === 0 && invItemIds.length === 0) return [];
  const clauses = [];
  const params = [];
  if (piItemIds.length > 0) {
    clauses.push(`ci.pi_item_id IN (${piItemIds.map(() => '?').join(',')})`);
    params.push(...piItemIds);
  }
  if (invItemIds.length > 0) {
    clauses.push(`(ci.pi_item_id IS NULL AND ci.item_id IN (${invItemIds.map(() => '?').join(',')}))`);
    params.push(...invItemIds);
  }
  return dbPrepare(`
    SELECT ci.id, ci.challan_id, ci.item_id, ci.pi_item_id, ci.quantity, ci.received_quantity,
           c.challan_number, c.challan_date, c.receiver_name, c.received_status, c.received_at, c.received_by, c.received_notes, c.pi_id, c.status
    FROM challan_items ci
    JOIN challans c ON ci.challan_id = c.id
    WHERE c.status = 'ACTIVE' AND (${clauses.join(' OR ')})
  `).all(...params);
}

function extractPrefix(name) {
  if (!name) return 'KADAL';
  // Handle initials like "K.A. DESIGN WEAR LTD." -> tokens: K, A, DESIGN, WEAR, LTD
  const tokens = name.split(/[\s./\\_-]+/).filter(Boolean);
  if (tokens.length >= 2) {
    const letters = tokens.map(t => t[0].toUpperCase()).join('');
    if (letters.length >= 2 && letters.length <= 6) return letters;
  }
  return 'KADAL';
}

function ensureProformaInvoicesSchema() {
  try {
    const row = dbPrepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='proforma_invoices'").get();
    if (row && row.sql && row.sql.includes("CHECK(status IN ('ACTIVE', 'CANCELLED', 'PAID'))")) {
      console.warn('[FinanceRepo] Removing legacy restrictive CHECK constraint on proforma_invoices table...');
      const { dbExec } = require('../connection');
      dbExec(`
        PRAGMA foreign_keys = OFF;
        DROP TABLE IF EXISTS proforma_invoices_v2;
        CREATE TABLE proforma_invoices_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          pi_number TEXT NOT NULL UNIQUE,
          bill_number TEXT,
          pi_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          bill_date DATETIME,
          recipient_id INTEGER,
          applicant_name TEXT NOT NULL,
          applicant_address TEXT,
          beneficiary_name TEXT NOT NULL DEFAULT 'K.A. DESIGN ACCESSORIES LTD.',
          beneficiary_address TEXT DEFAULT '356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH',
          beneficiary_bin TEXT DEFAULT '009212306-1201',
          bank_details TEXT DEFAULT 'UNITED COMMERCIAL BANK PLC.\nTONGI BRANCH\n18, S.K. MANNAN TOWER, CHERAG ALI\nGAZIPUR-1712, BANGLADESH\nSWIFT CODE: UCBLBDDHTNG',
          buyer TEXT,
          challan_ids TEXT,
          challan_numbers TEXT,
          currency TEXT DEFAULT 'USD',
          currency_symbol TEXT DEFAULT '$',
          total_quantity REAL DEFAULT 0,
          total_amount REAL DEFAULT 0,
          amount_in_words TEXT,
          net_weight TEXT DEFAULT '250 KGS',
          gross_weight TEXT DEFAULT '260 KGS',
          terms_conditions TEXT DEFAULT 'CASH ON DELIVERY.',
          prepared_by TEXT DEFAULT 'Md. Ariful Rahman\nAccounts & Admin\nK. A. Design Accessories Ltd.',
          authorized_by TEXT DEFAULT 'Maksudha Akter Kumu\nChairman\nK.A. DESIGN ACCESSORIES LTD.',
          accepted_by TEXT,
          status TEXT NOT NULL DEFAULT 'APPROVED',
          notes TEXT,
          created_by INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO proforma_invoices_v2 SELECT * FROM proforma_invoices;
        DROP TABLE proforma_invoices;
        ALTER TABLE proforma_invoices_v2 RENAME TO proforma_invoices;
        CREATE INDEX IF NOT EXISTS idx_pi_number ON proforma_invoices(pi_number);
        CREATE INDEX IF NOT EXISTS idx_pi_date ON proforma_invoices(pi_date);
        CREATE INDEX IF NOT EXISTS idx_pi_recipient ON proforma_invoices(recipient_id);
        PRAGMA foreign_keys = ON;
      `);
      console.log('[FinanceRepo] Table proforma_invoices recreated with full status support!');
    }
  } catch (err) {
    console.warn('[FinanceRepo] ensureProformaInvoicesSchema warning:', err.message);
  }
}

function normalizePiItem(it, idx) {
  const slNo = it.sl_no !== undefined ? it.sl_no : (it.slNo !== undefined ? it.slNo : idx + 1);
  const qty = Number(it.quantity !== undefined ? it.quantity : (it.order_quantity || 0));
  const rawDesc = it.item_description || it.itemDescription || it.description || it.name || 'Custom Accessory Item';
  const desc = String(rawDesc).replace(/\s*\(Color:\s*[^)]*\)/gi, '').trim() || 'Custom Accessory Item';
  let poStyle = it.po_style_no || it.poStyleNo || '';
  const poVal = it.order_number || it.orderNumber || '';
  const styleVal = it.style_name || it.styleName || '';
  let purchaseVal = it.purchase_no || it.purchaseNo || it.purchase_number || it.purchaseNumber || '';

  // If purchaseVal not explicitly provided, extract from poStyle string
  if (!purchaseVal && poStyle) {
    const match = poStyle.match(/Purchase(?:\s*No)?\s*[:=]\s*([^\n;]+)/i);
    if (match) purchaseVal = match[1].trim();
  }

  // Build clean poStyleClean for dedicated Order & Style column
  let poStyleClean = poStyle;
  if (poStyleClean && poStyleClean !== '-') {
    poStyleClean = poStyleClean.replace(/\s*\/\s*Purchase(?:\s*No)?\s*[:=]\s*[^\n;]+/i, '').trim();
    if (poVal && !poStyleClean.toLowerCase().includes('order:') && !poStyleClean.toLowerCase().includes('po:') && !poStyleClean.includes(poVal)) {
      poStyleClean = `Order: ${poVal} / ` + poStyleClean.replace(/^Style:\s*/i, 'Style: ');
    }
    poStyleClean = poStyleClean.replace(/^PO:\s*/i, 'Order: ').replace(/\s*\/\s*PO:\s*/gi, ' / Order: ');
  } else {
    const parts = [];
    if (poVal) parts.push(`Order: ${poVal}`);
    if (styleVal) parts.push(`Style: ${styleVal}`);
    poStyleClean = parts.length > 0 ? parts.join(' / ') : '-';
  }

  // Combined po_style_no for storage
  let combinedPoStyle = poStyleClean;
  if (purchaseVal && !combinedPoStyle.toLowerCase().includes('purchase')) {
    combinedPoStyle = combinedPoStyle !== '-'
      ? `${combinedPoStyle} / Purchase No: ${purchaseVal}`
      : `Purchase No: ${purchaseVal}`;
  }

  const unit = (it.unit || 'PCS').toUpperCase();
  const unitPrice = Number(it.unit_price !== undefined ? it.unit_price : (it.unitPrice !== undefined ? it.unitPrice : 0));
  const totalAmount = Number(it.total_amount !== undefined ? it.total_amount : (it.totalAmount !== undefined ? it.totalAmount : (qty * unitPrice).toFixed(2)));

  return {
    ...it,
    id: it.id,
    slNo,
    sl_no: slNo,
    challanId: it.challan_id || it.challanId || null,
    challan_id: it.challan_id || it.challanId || null,
    itemId: it.item_id || it.itemId || null,
    item_id: it.item_id || it.itemId || null,
    itemDescription: desc,
    item_description: desc,
    purchaseNo: purchaseVal,
    purchase_no: purchaseVal,
    poStyleNo: poStyleClean,
    po_style_no: combinedPoStyle,
    quantity: qty,
    unit,
    unitPrice,
    unit_price: unitPrice,
    totalAmount,
    total_amount: totalAmount,
    notes: it.notes || null
  };
}

/** Header fields accepted by update(): camelCase payload key -> DB column. */
const PI_UPDATE_FIELDS = {
  piNumber: 'pi_number',
  billNumber: 'bill_number',
  piDate: 'pi_date',
  billDate: 'bill_date',
  recipientId: 'recipient_id',
  applicantName: 'applicant_name',
  applicantAddress: 'applicant_address',
  beneficiaryName: 'beneficiary_name',
  beneficiaryAddress: 'beneficiary_address',
  beneficiaryBin: 'beneficiary_bin',
  bankDetails: 'bank_details',
  buyer: 'buyer',
  currency: 'currency',
  currencySymbol: 'currency_symbol',
  netWeight: 'net_weight',
  grossWeight: 'gross_weight',
  termsConditions: 'terms_conditions',
  status: 'status',
  notes: 'notes',
  challanNumbers: 'challan_numbers',
  amountInWords: 'amount_in_words'
};

/** Normalized PI item -> DB row (without pi_id). */
function toPiItemRow(it) {
  return {
    sl_no: it.slNo,
    challan_id: it.challanId || null,
    item_id: it.itemId || null,
    item_description: it.itemDescription,
    po_style_no: it.po_style_no || it.poStyleNo || null,
    quantity: it.quantity,
    unit: it.unit,
    unit_price: it.unitPrice,
    total_amount: it.totalAmount,
    notes: it.notes || null
  };
}

function normalizePi(pi) {
  if (!pi) return null;
  const rawNotes = pi._raw_notes !== undefined ? pi._raw_notes : pi.notes;
  const isSub = isSubcontractPi({ ...pi, _raw_notes: rawNotes });
  const cleanedNotes = stripSubcontractTags(rawNotes);
  const rawItems = pi.items || pi.proforma_invoice_items || [];
  const items = rawItems.map((it, idx) => normalizePiItem(it, idx));
  let piPurchase = pi.purchase_no || pi.purchaseNo || '';
  if (!piPurchase && cleanedNotes) {
    const match = cleanedNotes.match(/Purchase(?:\s*No)?\s*[:=]\s*([^\n;|]+)/i);
    if (match) piPurchase = match[1].trim();
  }
  if (!piPurchase && items.length > 0) {
    const itPurch = items.find(it => it.purchaseNo || it.purchase_no);
    if (itPurch) piPurchase = itPurch.purchaseNo || itPurch.purchase_no;
  }
  return {
    ...pi,
    _raw_notes: rawNotes,
    is_subcontract: isSub,
    isSubcontract: isSub,
    notes: cleanedNotes,
    purchase_no: piPurchase,
    purchaseNo: piPurchase,
    items,
    item_count: items.length,
    total_quantity: Number(pi.total_quantity !== undefined ? pi.total_quantity : items.reduce((s, i) => s + i.quantity, 0)),
    total_amount: Number(pi.total_amount !== undefined ? pi.total_amount : items.reduce((s, i) => s + i.totalAmount, 0))
  };
}

async function getTrackedSequence(seqKey) {
  let tracked = 0;
  if (isCloudEnabled()) {
    try {
      const { data } = await getSupabase()
        .from('settings')
        .select('value')
        .eq('key', seqKey)
        .maybeSingle();
      if (data && data.value) {
        const val = parseInt(data.value, 10);
        if (!isNaN(val) && val > tracked) tracked = val;
      }
    } catch (e) {
      console.warn('[FinanceRepo] Cloud getTrackedSequence warning:', e.message);
    }
  }

  try {
    const row = dbPrepare('SELECT value FROM settings WHERE key = ?').get(seqKey);
    if (row && row.value) {
      const val = parseInt(row.value, 10);
      if (!isNaN(val) && val > tracked) tracked = val;
    }
  } catch (e) {}

  return tracked;
}

async function saveTrackedSequence(seqKey, nextSeq) {
  const strVal = nextSeq.toString();

  // Local SQLite settings
  try {
    const existing = dbPrepare('SELECT id FROM settings WHERE key = ?').get(seqKey);
    if (existing) {
      dbPrepare('UPDATE settings SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE key = ?').run(strVal, seqKey);
    } else {
      dbPrepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(seqKey, strVal);
    }
    const { saveDatabase } = require('../connection');
    if (typeof saveDatabase === 'function') saveDatabase();
  } catch (e) {
    console.warn('[FinanceRepo] Local saveTrackedSequence warning:', e.message);
  }

  // Cloud Supabase settings
  if (isCloudEnabled()) {
    try {
      await getSupabase().from('settings').upsert({
        key: seqKey,
        value: strVal,
        updated_at: new Date().toISOString()
      }, { onConflict: 'key' });
    } catch (e) {
      console.warn('[FinanceRepo] Cloud saveTrackedSequence warning:', e.message);
    }
  }
}

async function syncSavedSequence(piNumber, billNumber) {
  if (piNumber) {
    const isSubNo = /^SC\//i.test(piNumber);
    const parts = piNumber.split('/').slice(isSubNo ? 1 : 0);
    if (parts.length >= 4) {
      const prefix = parts[0];
      const year = parts[2];
      const seq = parseInt(parts[3], 10);
      if (!isNaN(seq) && prefix && year) {
        const seqKey = isSubNo ? `seq:sc_pi:${prefix}:${year}` : `seq:pi:${prefix}:${year}`;
        const current = await getTrackedSequence(seqKey);
        if (seq >= current) {
          await saveTrackedSequence(seqKey, seq);
        }
      }
    }
  }
  if (billNumber) {
    const parts = (billNumber || '').split('/');
    if (parts.length >= 4) {
      let prefix = parts[0];
      let year = parts[2];
      let seq = parseInt(parts[3], 10);
      if (parts[0] === 'KA' && parts.length >= 5) {
        prefix = parts[1];
        year = parts[3];
        seq = parseInt(parts[4], 10);
      }
      if (!isNaN(seq) && prefix && year) {
        const seqKey = `seq:bill:${prefix}:${year}`;
        const current = await getTrackedSequence(seqKey);
        if (seq >= current) {
          await saveTrackedSequence(seqKey, seq);
        }
      }
    }
  }
}

const FinanceRepo = {
  async getAll(filters = {}) {
    if (isCloudEnabled()) {
      try {
        const supabase = getSupabase();
        let query = supabase.from('proforma_invoices').select(`
          *,
          users!proforma_invoices_created_by_fkey (full_name),
          recipients (name, receiver_address),
          proforma_invoice_items (*)
        `).order('pi_date', { ascending: false });

        if (filters.status) query = query.eq('status', filters.status);
        if (filters.recipientId) query = query.eq('recipient_id', filters.recipientId);
        if (filters.dateFrom) query = query.gte('pi_date', dayStartIso(filters.dateFrom));
        if (filters.dateTo) query = query.lte('pi_date', dayEndIso(filters.dateTo));

        // Pages of 200: every PI brings its item lines along
        const data = await fetchAllRows(query, { pageSize: 200 });

        const allPiLines = (data || []).flatMap(p => p.proforma_invoice_items || []);
        let challanItemsData = [];
        if (allPiLines.length > 0) {
          try {
            challanItemsData = await fetchCandidateChallanItemsForPisCloud(supabase, allPiLines);
          } catch (e) {
            console.warn('[FinanceRepo] Cloud challan stats fetch failed:', e.message);
          }
        }

        let result = (data || []).map(pi => {
          const items = pi.proforma_invoice_items || [];
          const recon = computePiFulfillment(pi, items, challanItemsData);

          return normalizePi({
            ...pi,
            _multiPiReconciled: true,
            created_by_name: pi.users?.full_name,
            items,
            total_ordered: recon.totalOrdered,
            dispatched_quantity: recon.totalDispatched,
            received_quantity: recon.totalReceived,
            fulfillment_pct: recon.overallFulfillmentPct,
            is_100_percent_received: recon.is100PercentReceived,
            can_transfer_to_bill: recon.canTransferToBill
          });
        }).filter(pi => matchesScope(pi.is_subcontract, filters));

        if (filters.type === 'bill') {
          result = result.filter(pi => Boolean(pi.bill_number));
        }

        if (filters.search) {
          const s = filters.search.toLowerCase();
          result = result.filter(pi => 
            pi.pi_number?.toLowerCase().includes(s) ||
            pi.bill_number?.toLowerCase().includes(s) ||
            pi.applicant_name?.toLowerCase().includes(s) ||
            pi.buyer?.toLowerCase().includes(s) ||
            pi.challan_numbers?.toLowerCase().includes(s)
          );
        }

        return result;
      } catch (cloudErr) {
        console.warn('[FinanceRepo] Cloud getAll failed, falling back to SQLite:', cloudErr.message);
      }
    }

    let where = [];
    let params = [];
    if (filters.status) { where.push('pi.status = ?'); params.push(filters.status); }
    if (filters.type === 'pi') {
      where.push("(pi.bill_number IS NULL OR pi.status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'IN_PRODUCTION', 'PARTIALLY_DELIVERED', 'DELIVERED', 'BILLED'))");
    } else if (filters.type === 'bill') {
      where.push("pi.bill_number IS NOT NULL");
    }
    if (filters.recipientId) { where.push('pi.recipient_id = ?'); params.push(filters.recipientId); }
    if (filters.dateFrom && filters.dateFrom.trim()) { where.push('datetime(pi.pi_date) >= ?'); params.push(dayStartSql(filters.dateFrom)); }
    if (filters.dateTo && filters.dateTo.trim()) { where.push('datetime(pi.pi_date) <= ?'); params.push(dayEndSql(filters.dateTo)); }
    if (filters.search && filters.search.trim()) {
      where.push('(pi.pi_number LIKE ? OR pi.bill_number LIKE ? OR pi.applicant_name LIKE ? OR pi.buyer LIKE ? OR pi.challan_numbers LIKE ?)');
      const s = `%${filters.search.trim()}%`;
      params.push(s, s, s, s, s);
    }

    const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `
      SELECT 
        pi.*,
        u.full_name as created_by_name,
        (SELECT COUNT(*) FROM proforma_invoice_items pii WHERE pii.pi_id = pi.id) as item_count
      FROM proforma_invoices pi
      LEFT JOIN users u ON pi.created_by = u.id
      ${w}
      ORDER BY pi.pi_date DESC, pi.id DESC
    `;
    const rows = dbPrepare(sql).all(...params);

    // Fetch items for each PI and compute strict item-level fulfillment
    return rows.map(pi => {
      const items = dbPrepare(`SELECT * FROM proforma_invoice_items WHERE pi_id = ? ORDER BY sl_no ASC, id ASC`).all(pi.id);
      const candidateCis = fetchCandidateChallanItemsSqlite(items);
      const recon = computePiFulfillment(pi, items, candidateCis);

      return normalizePi({
        ...pi,
        items,
        dispatched_quantity: recon.totalDispatched,
        received_quantity: recon.totalReceived,
        fulfillment_pct: recon.overallFulfillmentPct,
        is_100_percent_received: recon.is100PercentReceived,
        can_transfer_to_bill: recon.canTransferToBill
      });
    }).filter(pi => matchesScope(pi.is_subcontract, filters));
  },

  async getById(id) {
    if (isCloudEnabled()) {
      try {
        const supabase = getSupabase();
        const { data, error } = await supabase.from('proforma_invoices').select(`
          *,
          users!proforma_invoices_created_by_fkey (full_name),
          recipients (name, receiver_address),
          proforma_invoice_items (*)
        `).eq('id', id).maybeSingle();

        if (error) throw error;
        if (!data) return null;

        data.created_by_name = data.users?.full_name;
        data.items = (data.proforma_invoice_items || []).sort((a, b) => a.sl_no - b.sl_no);

        const candidateCis = await fetchCandidateChallanItemsForPisCloud(supabase, data.items);
        const recon = computePiFulfillment(data, data.items, candidateCis);

        data.dispatched_quantity = recon.totalDispatched;
        data.received_quantity = recon.totalReceived;
        data.fulfillment_pct = recon.overallFulfillmentPct;
        data.is_100_percent_received = recon.is100PercentReceived;
        data.can_transfer_to_bill = recon.canTransferToBill;

        return normalizePi(data);
      } catch (cloudErr) {
        console.warn('[FinanceRepo] Cloud getById failed, falling back to SQLite:', cloudErr.message);
      }
    }

    const pi = dbPrepare(`
      SELECT pi.*, u.full_name as created_by_name
      FROM proforma_invoices pi
      LEFT JOIN users u ON pi.created_by = u.id
      WHERE pi.id = ?
    `).get(id);

    if (pi) {
      pi.items = dbPrepare(`SELECT * FROM proforma_invoice_items WHERE pi_id = ? ORDER BY sl_no ASC, id ASC`).all(id);
      const candidateCis = fetchCandidateChallanItemsSqlite(pi.items);
      const recon = computePiFulfillment(pi, pi.items, candidateCis);
      pi.dispatched_quantity = recon.totalDispatched;
      pi.received_quantity = recon.totalReceived;
      pi.fulfillment_pct = recon.overallFulfillmentPct;
      pi.is_100_percent_received = recon.is100PercentReceived;
      pi.can_transfer_to_bill = recon.canTransferToBill;
    }
    return normalizePi(pi);
  },

  async getByNumber(piNumber) {
    if (isCloudEnabled()) {
      try {
        const { data, error } = await getSupabase().from('proforma_invoices').select(`
          *,
          users!proforma_invoices_created_by_fkey (full_name),
          proforma_invoice_items (*)
        `).eq('pi_number', piNumber).maybeSingle();
        if (error) throw error;
        if (!data) return null;
        data.items = (data.proforma_invoice_items || []).sort((a, b) => a.sl_no - b.sl_no);
        return normalizePi(data);
      } catch (cloudErr) {
        console.warn('[FinanceRepo] Cloud getByNumber failed, falling back to SQLite:', cloudErr.message);
      }
    }

    const pi = dbPrepare(`
      SELECT pi.*, u.full_name as created_by_name
      FROM proforma_invoices pi
      LEFT JOIN users u ON pi.created_by = u.id
      WHERE pi.pi_number = ?
    `).get(piNumber);

    if (pi) {
      pi.items = dbPrepare(`SELECT * FROM proforma_invoice_items WHERE pi_id = ? ORDER BY sl_no ASC, id ASC`).all(pi.id);
    }
    return normalizePi(pi);
  },

  async create(data) {
    const {
      piNumber,
      billNumber,
      piDate,
      billDate,
      recipientId,
      applicantName,
      applicantAddress,
      beneficiaryName,
      beneficiaryAddress,
      beneficiaryBin,
      bankDetails,
      buyer,
      challanIds,
      challanNumbers,
      currency,
      currencySymbol,
      totalQuantity,
      totalAmount,
      amountInWords,
      netWeight,
      grossWeight,
      termsConditions,
      preparedBy,
      authorizedBy,
      acceptedBy,
      status,
      notes,
      createdBy,
      items
    } = data;

    const challanIdsJson = JSON.stringify(challanIds || []);
    const safeCurrency = currency || 'USD';
    const safeCurrencySymbol = currencySymbol || '$';
    const safeStatus = status || 'ACTIVE';
    const normalizedItems = (items || []).map((it, idx) => normalizePiItem(it, idx));

    let finalNotes = stripSubcontractTags(notes) || '';
    const pNum = (data.purchaseNumber || data.purchaseNo || '').trim();
    if (pNum && !finalNotes.toLowerCase().includes('purchase no')) {
      finalNotes = finalNotes ? `${finalNotes} | Purchase No: ${pNum}` : `Purchase No: ${pNum}`;
    }
    const isSubPi = Boolean(data.isSubcontract || data.is_subcontract || /^SC\//i.test(piNumber || ''));
    finalNotes = encodeSubcontractText(finalNotes, isSubPi) || '';

    await this.assertBillNumberFree(billNumber);

    if (isCloudEnabled()) {
      let headerId = null;
      try {
        const supabase = getSupabase();
        const header = {
          pi_number: piNumber,
          bill_number: billNumber || null,
          pi_date: piDate || new Date().toISOString(),
          bill_date: billDate || null,
          recipient_id: recipientId || null,
          applicant_name: applicantName,
          applicant_address: applicantAddress || null,
          beneficiary_name: beneficiaryName || 'K.A. DESIGN ACCESSORIES LTD.',
          beneficiary_address: beneficiaryAddress || '356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH',
          beneficiary_bin: beneficiaryBin || '009212306-1201',
          bank_details: bankDetails || null,
          buyer: buyer || null,
          challan_ids: challanIds || [],
          challan_numbers: challanNumbers || null,
          currency: safeCurrency,
          currency_symbol: safeCurrencySymbol,
          total_quantity: Number(totalQuantity) || 0,
          total_amount: Number(totalAmount) || 0,
          amount_in_words: amountInWords || null,
          net_weight: netWeight || '250 KGS',
          gross_weight: grossWeight || '260 KGS',
          terms_conditions: termsConditions || 'CASH ON DELIVERY.',
          prepared_by: preparedBy || null,
          authorized_by: authorizedBy || null,
          accepted_by: acceptedBy || null,
          status: safeStatus,
          notes: finalNotes || null,
          created_by: createdBy || null
        };
        let { data: insertedPi, error: piErr } = await supabase.from('proforma_invoices').insert([header]).select().single();
        if (piErr?.code === '23514' && safeStatus === 'APPROVED') {
          // Older cloud databases only know ACTIVE / CANCELLED / PAID; ACTIVE means the same here
          ({ data: insertedPi, error: piErr } = await supabase.from('proforma_invoices').insert([{ ...header, status: 'ACTIVE' }]).select().single());
        }
        if (piErr) throw piErr;

        const piId = insertedPi.id;
        headerId = piId;

        if (normalizedItems.length > 0) {
          const itemRows = normalizedItems.map(it => ({
            pi_id: piId,
            sl_no: it.slNo,
            challan_id: it.challanId,
            item_id: it.itemId,
            item_description: it.itemDescription,
            po_style_no: it.po_style_no || it.poStyleNo || null,
            quantity: it.quantity,
            unit: it.unit,
            unit_price: it.unitPrice,
            total_amount: it.totalAmount,
            notes: it.notes || null
          }));

          const { error: itemsErr } = await supabase.from('proforma_invoice_items').insert(itemRows);
          if (itemsErr) throw itemsErr;
        }

        await syncSavedSequence(piNumber, billNumber);
        return { id: piId, piNumber };
      } catch (cloudErr) {
        // Never save only on this PC: the PI would be invisible to everyone else.
        // Remove the header if its item lines could not be saved.
        if (headerId) await getSupabase().from('proforma_invoices').delete().eq('id', headerId);
        throw cloudWriteError(cloudErr);
      }
    }

    // Local SQLite insert
    ensureProformaInvoicesSchema();

    let res;
    try {
      res = dbPrepare(`
        INSERT INTO proforma_invoices (
          pi_number, bill_number, pi_date, bill_date, recipient_id,
          applicant_name, applicant_address, beneficiary_name, beneficiary_address, beneficiary_bin,
          bank_details, buyer, challan_ids, challan_numbers, currency, currency_symbol,
          total_quantity, total_amount, amount_in_words, net_weight, gross_weight,
          terms_conditions, prepared_by, authorized_by, accepted_by, status, notes, created_by
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?
        )
      `).run(
        piNumber,
        billNumber || null,
        piDate || new Date().toISOString(),
        billDate || null,
        recipientId || null,
        applicantName,
        applicantAddress || null,
        beneficiaryName || 'K.A. DESIGN ACCESSORIES LTD.',
        beneficiaryAddress || '356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH',
        beneficiaryBin || '009212306-1201',
        bankDetails || null,
        buyer || null,
        challanIdsJson,
        challanNumbers || null,
        safeCurrency,
        safeCurrencySymbol,
        Number(totalQuantity) || 0,
        Number(totalAmount) || 0,
        amountInWords || null,
        netWeight || '250 KGS',
        grossWeight || '260 KGS',
        termsConditions || 'CASH ON DELIVERY.',
        preparedBy || null,
        authorizedBy || null,
        acceptedBy || null,
        safeStatus,
        finalNotes || null,
        createdBy || null
      );
    } catch (insertErr) {
      if (insertErr.message && insertErr.message.includes('CHECK constraint failed')) {
        console.warn('[FinanceRepo] Retrying insert with ACTIVE status due to legacy CHECK constraint...');
        res = dbPrepare(`
          INSERT INTO proforma_invoices (
            pi_number, bill_number, pi_date, bill_date, recipient_id,
            applicant_name, applicant_address, beneficiary_name, beneficiary_address, beneficiary_bin,
            bank_details, buyer, challan_ids, challan_numbers, currency, currency_symbol,
            total_quantity, total_amount, amount_in_words, net_weight, gross_weight,
            terms_conditions, prepared_by, authorized_by, accepted_by, status, notes, created_by
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?
          )
        `).run(
          piNumber,
          billNumber || null,
          piDate || new Date().toISOString(),
          billDate || null,
          recipientId || null,
          applicantName,
          applicantAddress || null,
          beneficiaryName || 'K.A. DESIGN ACCESSORIES LTD.',
          beneficiaryAddress || '356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH',
          beneficiaryBin || null,
          bankDetails || null,
          buyer || null,
          challanIdsJson,
          challanNumbers || null,
          safeCurrency,
          safeCurrencySymbol,
          Number(totalQuantity) || 0,
          Number(totalAmount) || 0,
          amountInWords || null,
          netWeight || '250 KGS',
          grossWeight || '260 KGS',
          termsConditions || 'CASH ON DELIVERY.',
          preparedBy || null,
          authorizedBy || null,
          acceptedBy || null,
          'ACTIVE',
          finalNotes || null,
          createdBy || null
        );
      } else {
        throw insertErr;
      }
    }

    const piId = res.lastInsertRowid;

    if (normalizedItems.length > 0) {
      for (const it of normalizedItems) {
        dbPrepare(`
          INSERT INTO proforma_invoice_items (
            pi_id, sl_no, challan_id, item_id, item_description,
            po_style_no, quantity, unit, unit_price, total_amount, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          piId,
          it.slNo,
          it.challanId,
          it.itemId,
          it.itemDescription,
          it.po_style_no || it.poStyleNo || null,
          it.quantity,
          it.unit,
          it.unitPrice,
          it.totalAmount,
          it.notes || null
        );
      }
    }

    await syncSavedSequence(piNumber, billNumber);
    return { id: piId, piNumber };
  },

  async update(id, data) {
    let existingSub = false;
    try {
      const ex = await this.getById(id);
      if (ex) existingSub = Boolean(ex.is_subcontract);
    } catch (e) {}
    if (data && data.notes !== undefined) {
      data = { ...data, notes: encodeSubcontractText(data.notes, existingSub) };
    } else if (data && (data.purchaseNumber !== undefined || data.purchaseNo !== undefined) && existingSub) {
      // keep existing notes intact
    }
    if (data.billNumber) await this.assertBillNumberFree(data.billNumber, id);
    const hasItems = Array.isArray(data.items);
    const normalizedItems = hasItems ? data.items.map((it, idx) => normalizePiItem(it, idx)) : [];

    if (isCloudEnabled()) {
      try {
        const supabase = getSupabase();
        const updateData = {};
        for (const [key, col] of Object.entries(PI_UPDATE_FIELDS)) {
          if (data[key] !== undefined) updateData[col] = data[key];
        }
        if (data.challanIds !== undefined) updateData.challan_ids = typeof data.challanIds === 'string' ? data.challanIds : JSON.stringify(data.challanIds);
        if (data.totalAmount !== undefined) updateData.total_amount = Number(data.totalAmount);
        if (data.totalQuantity !== undefined) updateData.total_quantity = Number(data.totalQuantity);
        updateData.updated_at = new Date().toISOString();

        const { data: updatedRows, error } = await supabase.from('proforma_invoices').update(updateData).eq('id', id).select('id');
        if (error) throw error;
        if (!updatedRows || updatedRows.length === 0) throw new Error('the PI was not found or you may not change it');

        if (hasItems) {
          const { data: existingRows, error: exErr } = await supabase
            .from('proforma_invoice_items').select('id').eq('pi_id', id);
          if (exErr) throw exErr;
          const existingIds = new Set((existingRows || []).map(r => String(r.id)));
          const keptIds = new Set();
          const newRows = [];

          for (const it of normalizedItems) {
            const row = toPiItemRow(it);
            if (it.id && existingIds.has(String(it.id))) {
              keptIds.add(String(it.id));
              const { error: upErr } = await supabase.from('proforma_invoice_items').update(row).eq('id', it.id);
              if (upErr) throw upErr;
            } else {
              newRows.push({ ...row, pi_id: id });
            }
          }

          const removedIds = (existingRows || []).map(r => r.id).filter(rid => !keptIds.has(String(rid)));
          if (removedIds.length > 0) {
            const { error: unlinkErr } = await supabase.from('challan_items').update({ pi_item_id: null }).in('pi_item_id', removedIds);
            if (unlinkErr) throw unlinkErr;
            const { error: delErr } = await supabase.from('proforma_invoice_items').delete().in('id', removedIds);
            if (delErr) throw delErr;
          }
          if (newRows.length > 0) {
            const { error: insErr } = await supabase.from('proforma_invoice_items').insert(newRows);
            if (insErr) throw insErr;
          }
        }

        await syncSavedSequence(data.piNumber, data.billNumber);
        return true;
      } catch (cloudErr) {
        throw cloudWriteError(cloudErr);
      }
    }

    const sets = [];
    const params = [];
    for (const [key, col] of Object.entries(PI_UPDATE_FIELDS)) {
      if (data[key] !== undefined) { sets.push(`${col} = ?`); params.push(data[key]); }
    }
    if (data.challanIds !== undefined) {
      sets.push('challan_ids = ?');
      params.push(typeof data.challanIds === 'string' ? data.challanIds : JSON.stringify(data.challanIds));
    }
    if (data.totalAmount !== undefined) { sets.push('total_amount = ?'); params.push(Number(data.totalAmount)); }
    if (data.totalQuantity !== undefined) { sets.push('total_quantity = ?'); params.push(Number(data.totalQuantity)); }
    sets.push('updated_at = CURRENT_TIMESTAMP');

    params.push(id);
    dbPrepare(`UPDATE proforma_invoices SET ${sets.join(', ')} WHERE id = ?`).run(...params);

    if (hasItems) {
      const existingRows = dbPrepare('SELECT id FROM proforma_invoice_items WHERE pi_id = ?').all(id);
      const existingIds = new Set(existingRows.map(r => String(r.id)));
      const keptIds = new Set();

      for (const it of normalizedItems) {
        const r = toPiItemRow(it);
        if (it.id && existingIds.has(String(it.id))) {
          keptIds.add(String(it.id));
          dbPrepare(`
            UPDATE proforma_invoice_items SET
              sl_no = ?, challan_id = ?, item_id = ?, item_description = ?, po_style_no = ?,
              quantity = ?, unit = ?, unit_price = ?, total_amount = ?, notes = ?
            WHERE id = ? AND pi_id = ?
          `).run(r.sl_no, r.challan_id, r.item_id, r.item_description, r.po_style_no,
            r.quantity, r.unit, r.unit_price, r.total_amount, r.notes, it.id, id);
        } else {
          dbPrepare(`
            INSERT INTO proforma_invoice_items (
              pi_id, sl_no, challan_id, item_id, item_description,
              po_style_no, quantity, unit, unit_price, total_amount, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, r.sl_no, r.challan_id, r.item_id, r.item_description,
            r.po_style_no, r.quantity, r.unit, r.unit_price, r.total_amount, r.notes);
        }
      }

      for (const row of existingRows) {
        if (keptIds.has(String(row.id))) continue;
        try { dbPrepare('UPDATE challan_items SET pi_item_id = NULL WHERE pi_item_id = ?').run(row.id); } catch (e) { /* column may not exist on legacy DBs */ }
        dbPrepare('DELETE FROM proforma_invoice_items WHERE id = ?').run(row.id);
      }
    }

    await syncSavedSequence(data.piNumber, data.billNumber);
    return true;
  },

  async delete(id) {
    const old = await this.getById(id);
    const piNumber = old?.pi_number;
    const itemIds = (old?.items || []).map(i => i.id).filter(Boolean);

    if (isCloudEnabled()) {
      const sb = getSupabase();
      const run = async (query) => {
        const { data, error } = await query;
        if (error) throw cloudWriteError(error);
        return data;
      };
      const undo = []; // the cloud has no rollback, so a refused step puts the earlier ones back
      try {
        const linkedChallans = await run(sb.from('challans').update({ pi_id: null }).eq('pi_id', id).select('id'));
        if (linkedChallans?.length) {
          undo.push(() => sb.from('challans').update({ pi_id: id }).in('id', linkedChallans.map(c => c.id)));
        }
        if (itemIds.length > 0) {
          const linkedLines = await run(sb.from('challan_items').select('id, pi_item_id').in('pi_item_id', itemIds));
          await run(sb.from('challan_items').update({ pi_item_id: null }).in('pi_item_id', itemIds));
          for (const line of linkedLines || []) {
            undo.push(() => sb.from('challan_items').update({ pi_item_id: line.pi_item_id }).eq('id', line.id));
          }
        }
        const lines = await run(sb.from('proforma_invoice_items').delete().eq('pi_id', id).select('*'));
        if (lines?.length) undo.push(() => sb.from('proforma_invoice_items').insert(lines));
        const deletedRows = await run(sb.from('proforma_invoices').delete().eq('id', id).select('id'));
        if (!deletedRows || deletedRows.length === 0) throw new Error('The PI was not deleted: it was not found or you may not delete it.');
      } catch (err) {
        for (const step of undo.reverse()) {
          const { error } = await step();
          if (error) console.error('[FinanceRepo] Could not restore after a refused delete:', error.message);
        }
        throw err;
      }
    } else {
      dbPrepare('UPDATE challans SET pi_id = NULL WHERE pi_id = ?').run(id);
      for (const itemId of itemIds) {
        dbPrepare('UPDATE challan_items SET pi_item_id = NULL WHERE pi_item_id = ?').run(itemId);
      }
      dbPrepare('DELETE FROM proforma_invoice_items WHERE pi_id = ?').run(id);
      dbPrepare('DELETE FROM proforma_invoices WHERE id = ?').run(id);
    }

    // Recalculate and restore sequence counter if deleted PI was the highest sequence
    try {
      if (piNumber) {
        // "PREFIX/KADAL/2026/7", or "SC/PREFIX/KADAL/2026/7" for subcontract
        const isSubNo = /^SC\//i.test(piNumber);
        const parts = piNumber.split('/').slice(isSubNo ? 1 : 0);
        if (parts.length >= 4) {
          const prefix = parts[0];
          const year = parts[2];
          const deletedSeq = parseInt(parts[3], 10);
          const seqKey = isSubNo ? `seq:sc_pi:${prefix}:${year}` : `seq:pi:${prefix}:${year}`;
          const pattern = `${isSubNo ? 'SC/' : ''}${prefix}/KADAL/${year}/%`;
          const seqIdx = isSubNo ? 4 : 3;

          let maxDbSeq = 0;
          if (isCloudEnabled()) {
            try {
              const { data } = await getSupabase()
                .from('proforma_invoices')
                .select('pi_number')
                .ilike('pi_number', pattern);
              (data || []).forEach(row => {
                const p = (row.pi_number || '').split('/');
                if (p.length > seqIdx) {
                  const s = parseInt(p[seqIdx], 10);
                  if (!isNaN(s) && s > maxDbSeq) maxDbSeq = s;
                }
              });
            } catch (e) {}
          }

          try {
            const rows = dbPrepare(`SELECT pi_number FROM proforma_invoices WHERE pi_number LIKE ?`).all(pattern);
            rows.forEach(row => {
              const p = (row.pi_number || '').split('/');
              if (p.length > seqIdx) {
                const s = parseInt(p[seqIdx], 10);
                if (!isNaN(s) && s > maxDbSeq) maxDbSeq = s;
              }
            });
          } catch (e) {}

          const trackedSeq = await getTrackedSequence(seqKey);
          if (deletedSeq >= trackedSeq || trackedSeq > maxDbSeq) {
            await saveTrackedSequence(seqKey, maxDbSeq);
          }
        }
      }
    } catch (seqErr) {
      console.warn('[FinanceRepo] Sequence reset on delete warning:', seqErr.message);
    }

    const { saveDatabase } = require('../connection');
    if (typeof saveDatabase === 'function') saveDatabase();
    return true;
  },

  /** Two PIs must not carry the same Commercial Bill number. */
  async assertBillNumberFree(billNumber, exceptPiId = null) {
    const number = String(billNumber || '').trim();
    if (!number) return;
    let rows;
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('proforma_invoices').select('id, pi_number').eq('bill_number', number).limit(5);
      if (error) throw cloudWriteError(error);
      rows = data || [];
    } else {
      rows = dbPrepare('SELECT id, pi_number FROM proforma_invoices WHERE bill_number = ?').all(number);
    }
    const clash = rows.find(r => String(r.id) !== String(exceptPiId));
    if (clash) throw new Error(`Bill Number "${number}" is already used by PI ${clash.pi_number}`);
  },

  async getNextNumber(applicantName, options = {}) {
    const isSub = Boolean(options?.subcontract);
    const year = new Date().getFullYear();
    const prefix = extractPrefix(applicantName); // e.g. KADWL
    const head = isSub ? `SC/${prefix}/KADAL/${year}` : `${prefix}/KADAL/${year}`;
    const pattern = `${head}/%`;
    const seqKey = isSub ? `seq:sc_pi:${prefix}:${year}` : `seq:pi:${prefix}:${year}`;
    const seqIdx = isSub ? 4 : 3;

    let maxDbSeq = 0;
    if (isCloudEnabled()) {
      try {
        const data = await fetchAllRows(getSupabase()
          .from('proforma_invoices')
          .select('pi_number')
          .ilike('pi_number', pattern));

        (data || []).forEach(row => {
          const parts = (row.pi_number || '').split('/');
          if (parts.length > seqIdx) {
            const seq = parseInt(parts[seqIdx], 10);
            if (!isNaN(seq) && seq > maxDbSeq) maxDbSeq = seq;
          }
        });
      } catch (cloudErr) {
        console.warn('[FinanceRepo] Cloud getNextNumber failed, falling back to SQLite:', cloudErr.message);
      }
    }

    try {
      const rows = dbPrepare(`SELECT pi_number FROM proforma_invoices WHERE pi_number LIKE ?`).all(pattern);
      rows.forEach(row => {
        const parts = (row.pi_number || '').split('/');
        if (parts.length > seqIdx) {
          const seq = parseInt(parts[seqIdx], 10);
          if (!isNaN(seq) && seq > maxDbSeq) maxDbSeq = seq;
        }
      });
    } catch (e) {}

    // Highest ever recorded sequence in persistent settings
    const trackedSeq = await getTrackedSequence(seqKey);

    // Candidates start strictly after the maximum ever generated or stored
    let nextSeq = Math.max(maxDbSeq, trackedSeq) + 1;

    // Safety loop: ensure uniqueness across both cloud and local DB
    let isUnique = false;
    while (!isUnique) {
      const candidate = `${head}/${nextSeq}`;
      let exists = false;

      if (isCloudEnabled()) {
        try {
          const { data } = await getSupabase()
            .from('proforma_invoices')
            .select('id')
            .eq('pi_number', candidate)
            .limit(1);
          if (data && data.length > 0) exists = true;
        } catch (e) {}
      }

      if (!exists) {
        try {
          const row = dbPrepare('SELECT id FROM proforma_invoices WHERE pi_number = ?').get(candidate);
          if (row) exists = true;
        } catch (e) {}
      }

      if (!exists) {
        try {
          if (isCloudEnabled()) {
            const { data } = await getSupabase()
              .from('approvals')
              .select('id, data')
              .eq('type', 'CREATE_PI')
              .eq('status', 'PENDING');
            (data || []).forEach(p => {
              const d = typeof p.data === 'string' ? JSON.parse(p.data) : p.data;
              if (d?.piNumber === candidate) exists = true;
            });
          } else {
            const pRows = dbPrepare("SELECT data FROM approvals WHERE type = 'CREATE_PI' AND status = 'PENDING'").all();
            pRows.forEach(p => {
              const d = typeof p.data === 'string' ? JSON.parse(p.data) : p.data;
              if (d?.piNumber === candidate) exists = true;
            });
          }
        } catch (e) {}
      }

      if (!exists) {
        isUnique = true;
      } else {
        nextSeq++;
      }
    }

    // Persist immediately: once generated, this sequence number is reserved and will not generate again!
    await saveTrackedSequence(seqKey, nextSeq);

    return `${head}/${nextSeq}`;
  },

  async getNextBillNumber(applicantName, options = {}) {
    const isSub = Boolean(options?.subcontract);
    const year = new Date().getFullYear();
    const prefix = extractPrefix(applicantName);
    const billHead = isSub ? `SC-KA/${prefix}/KADAL/${year}` : `KA/${prefix}/KADAL/${year}`;
    const pattern = `${billHead}/%`;
    const patternLegacy = isSub ? `SC/${prefix}/KADAL/${year}/%` : `${prefix}/KADAL/${year}/%`;
    const seqKey = isSub ? `seq:sc_bill:${prefix}:${year}` : `seq:bill:${prefix}:${year}`;

    let maxDbSeq = 0;
    if (isCloudEnabled()) {
      try {
        const { data } = await getSupabase()
          .from('proforma_invoices')
          .select('bill_number')
          .not('bill_number', 'is', null)
          .or(`bill_number.ilike.${pattern},bill_number.ilike.${patternLegacy}`);

        (data || []).forEach(row => {
          const parts = (row.bill_number || '').split('/');
          if ((parts[0] === 'KA' || parts[0] === 'SC-KA') && parts.length >= 5) {
            const seq = parseInt(parts[4], 10);
            if (!isNaN(seq) && seq > maxDbSeq) maxDbSeq = seq;
          } else if (parts.length >= 4) {
            const seq = parseInt(parts[parts.length - 1], 10);
            if (!isNaN(seq) && seq > maxDbSeq) maxDbSeq = seq;
          }
        });
      } catch (cloudErr) {
        console.warn('[FinanceRepo] Cloud getNextBillNumber failed, falling back to SQLite:', cloudErr.message);
      }
    }

    try {
      const rows = dbPrepare(`SELECT bill_number FROM proforma_invoices WHERE bill_number LIKE ? OR bill_number LIKE ?`).all(pattern, patternLegacy);
      rows.forEach(row => {
        const parts = (row.bill_number || '').split('/');
        if ((parts[0] === 'KA' || parts[0] === 'SC-KA') && parts.length >= 5) {
          const seq = parseInt(parts[4], 10);
          if (!isNaN(seq) && seq > maxDbSeq) maxDbSeq = seq;
        } else if (parts.length >= 4) {
          const seq = parseInt(parts[parts.length - 1], 10);
          if (!isNaN(seq) && seq > maxDbSeq) maxDbSeq = seq;
        }
      });
    } catch (e) {}

    const trackedSeq = await getTrackedSequence(seqKey);
    let nextSeq = Math.max(maxDbSeq, trackedSeq) + 1;

    let isUnique = false;
    while (!isUnique) {
      const candidate = `${billHead}/${nextSeq}`;
      let exists = false;

      if (isCloudEnabled()) {
        try {
          const { data } = await getSupabase()
            .from('proforma_invoices')
            .select('id')
            .eq('bill_number', candidate)
            .limit(1);
          if (data && data.length > 0) exists = true;
        } catch (e) {}
      }

      if (!exists) {
        try {
          const row = dbPrepare('SELECT id FROM proforma_invoices WHERE bill_number = ?').get(candidate);
          if (row) exists = true;
        } catch (e) {}
      }

      if (!exists) {
        isUnique = true;
      } else {
        nextSeq++;
      }
    }

    // Persist immediately: once generated, this sequence number is reserved and will not generate again!
    await saveTrackedSequence(seqKey, nextSeq);

    return `${billHead}/${nextSeq}`;
  },

  async getUsedChallanIds() {
    const used = new Set();
    if (isCloudEnabled()) {
      try {
        const data = await fetchAllRows(getSupabase()
          .from('proforma_invoices')
          .select('challan_ids')
          .neq('status', 'CANCELLED'));

        (data || []).forEach(row => {
          try {
            const ids = typeof row.challan_ids === 'string' ? JSON.parse(row.challan_ids) : row.challan_ids;
            if (Array.isArray(ids)) {
              ids.forEach(id => used.add(Number(id)));
            }
          } catch (e) {}
        });
        return Array.from(used);
      } catch (cloudErr) {
        console.warn('[FinanceRepo] Cloud getUsedChallanIds failed, falling back to SQLite:', cloudErr.message);
      }
    }

    const rows = dbPrepare(`SELECT challan_ids FROM proforma_invoices WHERE status != 'CANCELLED'`).all();
    rows.forEach(row => {
      try {
        const ids = typeof row.challan_ids === 'string' ? JSON.parse(row.challan_ids) : row.challan_ids;
        if (Array.isArray(ids)) {
          ids.forEach(id => used.add(Number(id)));
        }
      } catch (e) {}
    });
    return Array.from(used);
  },

  async getPiReconciliation(id) {
    const pi = await this.getById(id);
    if (!pi) return null;

    const piItems = pi.items || [];
    let chItemRowsAll = [];
    const challanById = new Map();

    if (isCloudEnabled()) {
      try {
        const supabase = getSupabase();
        chItemRowsAll = await fetchCandidateChallanItemsForPisCloud(supabase, piItems);
        for (const ci of chItemRowsAll) {
          if (ci.challans && ci.challans.id) {
            challanById.set(Number(ci.challans.id), ci.challans);
          }
        }
      } catch (e) {
        console.warn('[FinanceRepo] Cloud getPiReconciliation failed:', e.message);
      }
    } else {
      chItemRowsAll = fetchCandidateChallanItemsSqlite(piItems);
      for (const ci of chItemRowsAll) {
        challanById.set(Number(ci.challan_id), {
          id: ci.challan_id,
          challan_number: ci.challan_number,
          challan_date: ci.challan_date,
          receiver_name: ci.receiver_name,
          received_status: ci.received_status,
          received_at: ci.received_at,
          received_by: ci.received_by,
          received_notes: ci.received_notes,
          status: ci.status,
        });
      }
    }

    const recon = computePiFulfillment(pi, piItems, chItemRowsAll);
    const challans = recon.matchedChallanIds
      .map(cid => challanById.get(Number(cid)))
      .filter(Boolean)
      .sort((a, b) => new Date(b.challan_date || 0) - new Date(a.challan_date || 0));

    return {
      _multiPiReconciled: true,
      pi,
      items: recon.items,
      challans,
      totalOrdered: recon.totalOrdered,
      totalDispatched: recon.totalDispatched,
      totalReceived: recon.totalReceived,
      overallFulfillmentPct: recon.overallFulfillmentPct,
      is100PercentReceived: recon.is100PercentReceived,
      canTransferToBill: recon.canTransferToBill
    };
  },

  async checkAndUpdatePiStatus(id) {
    const pi = await this.getById(id);
    if (!pi || pi.status === 'BILLED' || pi.status === 'CANCELLED') return;

    const recon = await this.getPiReconciliation(id);
    if (!recon) return;

    let newStatus = null;
    if (recon.is100PercentReceived) {
      newStatus = 'DELIVERED';
    } else if (recon.totalReceived > 0) {
      newStatus = 'PARTIALLY_DELIVERED';
    } else if (recon.totalDispatched > 0) {
      newStatus = 'IN_PRODUCTION';
    } else if (DELIVERY_STATUSES.includes(pi.status)) {
      // Its last challan was cancelled or deleted: nothing is on the way any more
      newStatus = 'APPROVED';
    }

    if (newStatus && newStatus !== pi.status) {
      if (isCloudEnabled()) {
        const { error } = await getSupabase().from('proforma_invoices').update({ 
          status: newStatus, 
          updated_at: new Date().toISOString() 
        }).eq('id', id);
        if (error) console.warn('[FinanceRepo] Cloud checkAndUpdatePiStatus failed:', error.message);
      } else {
        dbPrepare(`UPDATE proforma_invoices SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(newStatus, id);
      }
    }
  },

  async transferPiToBill(id, customBillNumber = null, customBillDate = null) {
    const recon = await this.getPiReconciliation(id);
    if (!recon) throw new Error('Proforma Invoice not found');
    if (!recon.is100PercentReceived) {
      throw new Error('PI cannot be transferred to Bill: 100% of order quantities must be received from Recipient side first.');
    }
    if (recon.pi.status === 'BILLED' || recon.pi.bill_number) {
      throw new Error(`This PI has already been transferred to Bill (${recon.pi.bill_number}).`);
    }

    const billNumber = (customBillNumber && customBillNumber.trim()) 
      ? customBillNumber.trim() 
      : await this.getNextBillNumber(recon.pi.applicant_name, { subcontract: Boolean(recon.pi.is_subcontract) });
    const billDate = customBillDate || new Date().toISOString();
    const challanIds = recon.challans.map(c => c.id);
    const challanNumbers = recon.challans.map(c => c.challan_number).join(', ');

    await this.update(id, {
      billNumber,
      billDate,
      challanIds,
      challanNumbers,
      status: 'BILLED'
    });

    return {
      id,
      billNumber,
      billDate,
      challanNumbers
    };
  },

  /** Propagate edited inventory item fields to linked non-BILLED PIs and pending CREATE_PI approvals. */
  async syncItemUpdates(itemId, updatedItem, oldItem = null) {
    if (!itemId || !updatedItem) return;

    const {
      isPiLockedForItemSync,
      buildPiLineFieldsFromItem,
      computePiHeaderTotals,
      updateNotesPurchaseNo,
      syncPendingCreatePiPayload,
      syncItemToSupabasePis,
    } = await import('../../../shared/pi-item-sync.mjs');

    if (isCloudEnabled()) {
      try {
        await syncItemToSupabasePis(getSupabase(), itemId, updatedItem, oldItem, numberToCurrencyWords);
      } catch (cloudErr) {
        console.warn('[FinanceRepo] Cloud syncItemUpdates failed:', cloudErr.message);
      }
    }

    // Always keep local SQLite PIs and pending approvals in sync when present locally
    try {
      const oldPurchaseNo = oldItem ? String(oldItem.purchaseNo ?? oldItem.purchase_no ?? '').trim() : '';
      const newPurchaseNo = updatedItem.purchaseNo !== undefined || updatedItem.purchase_no !== undefined
        ? String(updatedItem.purchaseNo ?? updatedItem.purchase_no ?? '').trim()
        : oldPurchaseNo;

      let localChanged = false;
      const matchedPiRows = dbPrepare('SELECT DISTINCT pi_id FROM proforma_invoice_items WHERE item_id = ?').all(itemId);
      const piIds = matchedPiRows.map(r => r.pi_id).filter(Boolean);
      let activeChallanPiIds = new Set();
      if (piIds.length > 0) {
        const placeholders = piIds.map(() => '?').join(',');
        const chRows = dbPrepare(
          `SELECT DISTINCT pi_id FROM challans WHERE pi_id IN (${placeholders}) AND status = 'ACTIVE'`
        ).all(...piIds);
        activeChallanPiIds = new Set(chRows.map(r => String(r.pi_id)));
      }

      for (const piId of piIds) {
        const pi = dbPrepare('SELECT id, status, bill_number, challan_ids, currency, notes FROM proforma_invoices WHERE id = ?').get(piId);
        const allLines = dbPrepare('SELECT * FROM proforma_invoice_items WHERE pi_id = ? ORDER BY sl_no ASC, id ASC').all(piId);
        if (isPiLockedForItemSync({ ...pi, items: allLines }, activeChallanPiIds)) continue;
        const updatedLines = allLines.map((line) => {
          if (String(line.item_id) !== String(itemId)) return line;
          const synced = buildPiLineFieldsFromItem(updatedItem, line, oldItem);
          dbPrepare(`
            UPDATE proforma_invoice_items SET
              item_description = ?, po_style_no = ?, quantity = ?, unit = ?, unit_price = ?, total_amount = ?
            WHERE id = ?
          `).run(
            synced.item_description, synced.po_style_no, synced.quantity,
            synced.unit, synced.unit_price, synced.total_amount, line.id
          );
          localChanged = true;
          return { ...line, ...synced };
        });

        const headerTotals = computePiHeaderTotals(updatedLines, pi.currency || 'USD', numberToCurrencyWords);
        const nextNotes = updateNotesPurchaseNo(pi.notes, oldPurchaseNo, newPurchaseNo);
        dbPrepare(`
          UPDATE proforma_invoices SET
            total_quantity = ?, total_amount = ?, amount_in_words = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(headerTotals.total_quantity, headerTotals.total_amount, headerTotals.amount_in_words, nextNotes, piId);
        localChanged = true;
      }

      const pendingApprovals = dbPrepare(
        "SELECT id, data FROM approvals WHERE type = 'CREATE_PI' AND status = 'PENDING'"
      ).all();
      for (const app of pendingApprovals) {
        let parsed;
        try { parsed = JSON.parse(app.data); } catch { continue; }
        const { changed, payload } = syncPendingCreatePiPayload(parsed, itemId, updatedItem, oldItem, numberToCurrencyWords);
        if (!changed) continue;
        dbPrepare('UPDATE approvals SET data = ? WHERE id = ?').run(JSON.stringify(payload), app.id);
        localChanged = true;
      }

      if (localChanged) {
        const { saveDatabase } = require('../connection');
        if (typeof saveDatabase === 'function') saveDatabase();
      }
    } catch (sqliteErr) {
      console.warn('[FinanceRepo] Local syncItemUpdates warning:', sqliteErr.message);
    }
  }
};

module.exports = FinanceRepo;
