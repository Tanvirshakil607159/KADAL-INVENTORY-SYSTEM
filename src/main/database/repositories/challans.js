const { dbPrepare, dbTransaction, getSupabase, isCloudEnabled } = require('../connection');
const { dayStartIso, dayEndIso, dayStartSql, dayEndSql, inLocalRange } = require('../../utils/date-range');
const { fetchAllRows, fetchAllParallel } = require('../../utils/cloud-fetch');
const {
  isSubcontractChallan,
  encodeSubcontractText,
  stripSubcontractTags,
  matchesScope,
} = require('../../../shared/subcontract-utils');
const {
  enrichChallansFromLookup,
  enrichChallansWithMultiPiCloud,
  resolveMultiPiForItemsCloud,
  getAffectedPiIdsForChallanCloud,
  syncAffectedPisCloud,
} = require('../../../shared/multi-pi-reconciliation');

/** { itemId: quantity delivered on active challans } for the given items. */
async function fetchShippedTotals(supabase, itemIds = []) {
  const ids = [...new Set(itemIds.map(Number).filter(Boolean))];
  const totals = {};
  for (let i = 0; i < ids.length; i += 200) {
    const rows = await fetchAllRows(supabase
      .from('challan_items')
      .select('item_id, quantity, challans!inner(status)')
      .in('item_id', ids.slice(i, i + 200))
      .eq('challans.status', 'ACTIVE'));
    for (const r of rows) totals[r.item_id] = (totals[r.item_id] || 0) + (Number(r.quantity) || 0);
  }
  return totals;
}

function getAffectedPiIdsSqlite(challanId) {
  const pids = new Set();
  const ch = dbPrepare('SELECT pi_id FROM challans WHERE id = ?').get(challanId);
  if (ch?.pi_id) pids.add(Number(ch.pi_id));
  const rows = dbPrepare(`
    SELECT DISTINCT pii.pi_id
    FROM challan_items ci
    JOIN proforma_invoice_items pii ON (ci.pi_item_id = pii.id OR (ci.pi_item_id IS NULL AND ci.item_id = pii.item_id))
    WHERE ci.challan_id = ?
  `).all(challanId);
  for (const r of rows) if (r.pi_id) pids.add(Number(r.pi_id));
  return Array.from(pids);
}

async function syncAffectedPisSqlite(piIds = []) {
  const FinanceRepo = require('./finance');
  const unique = [...new Set((piIds || []).map(Number).filter(Boolean))];
  for (const pid of unique) {
    try {
      const pi = dbPrepare('SELECT id, status, bill_number FROM proforma_invoices WHERE id = ?').get(pid);
      if (!pi || pi.status === 'BILLED' || pi.status === 'CANCELLED' || pi.bill_number) continue;
      const linkedChallans = dbPrepare(`
        SELECT DISTINCT c.id, c.challan_number
        FROM challans c
        JOIN challan_items ci ON ci.challan_id = c.id
        JOIN proforma_invoice_items pii ON (ci.pi_item_id = pii.id OR (ci.pi_item_id IS NULL AND ci.item_id = pii.item_id))
        WHERE pii.pi_id = ? AND c.status = 'ACTIVE'
        ORDER BY c.id ASC
      `).all(pid);
      const ids = linkedChallans.map(c => c.id);
      const numbers = linkedChallans.map(c => c.challan_number).join(', ');
      dbPrepare('UPDATE proforma_invoices SET challan_ids = ?, challan_numbers = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(JSON.stringify(ids), numbers || null, pid);
      await FinanceRepo.checkAndUpdatePiStatus(pid);
    } catch (e) {
      console.warn('[ChallansRepo] Error syncing SQLite PI:', e.message);
    }
  }
}

/** RECEIVED when every line is complete, PARTIAL when something arrived, else PENDING. */
function receiptStatus(lines) {
  const received = lines.map(l => Number(l.received_quantity) || 0);
  if (lines.every((l, i) => received[i] >= (Number(l.quantity) || 0))) return 'RECEIVED';
  return received.some(q => q > 0) ? 'PARTIAL' : 'PENDING';
}

// Sequence part of "<prefix>-<yyyymmdd>-<seq>[-REJ]". Reading what follows the known head keeps
// prefixes that themselves contain hyphens (e.g. "KA-CH") working.
function seqAfterPrefix(number, head) {
  if (!number || !number.toUpperCase().startsWith(head.toUpperCase())) return NaN;
  return parseInt(number.slice(head.length), 10);
}

function stripTruckTag(notes) {
  if (!notes) return null;
  const cleaned = String(notes).replace(/\s*\[TRU?CK_NO:[^\]]+\]\s*/gi, ' ').replace(/\s*\[TRACK_NO:[^\]]+\]\s*/gi, ' ').trim();
  return stripSubcontractTags(cleaned);
}

function encodeChallanNotesWithTruck(notes, truckNumber, isSubcontract = false) {
  const cleanNotes = stripTruckTag(notes) || '';
  const cleanTruck = String(truckNumber || '').replace(/[\[\]\r\n]/g, '').trim();
  let combined = cleanNotes;
  if (cleanTruck) {
    const tag = `[TRUCK_NO:${cleanTruck}]`;
    combined = combined ? `${combined} ${tag}` : tag;
  }
  return encodeSubcontractText(combined, isSubcontract);
}

function normalizeChallanTruck(record) {
  if (!record) return record;
  const rawNotes = record._raw_notes !== undefined ? record._raw_notes : record.notes;
  const isSub = isSubcontractChallan({ ...record, _raw_notes: rawNotes });
  let truck = record.truck_number || record.truckNumber || record.track_number || record.trackNumber || '';
  if (!truck && rawNotes) {
    const match = String(rawNotes).match(/\[(?:TRUCK_NO|TRACK_NO):([^\]]+)\]/i);
    if (match && match[1]) truck = match[1].trim();
  }
  const cleanTruck = String(truck || '').trim() || null;
  record._raw_notes = rawNotes;
  record.is_subcontract = isSub;
  record.isSubcontract = isSub;
  record.truck_number = cleanTruck;
  record.truckNumber = cleanTruck;
  record.track_number = cleanTruck;
  record.notes = stripTruckTag(rawNotes);
  return record;
}

const ChallansRepo = {
  async getAll(filters = {}) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const challanSelect = `
        *,
        users!challans_created_by_fkey (full_name),
        challan_items (id, item_id, pi_item_id, quantity, received_quantity, items (name, buyer_name, style_name, order_number, purchase_no))
      `;
      let data = [];

      if (filters.onlyWithPi && !filters.limit) {
        // Superfast parallel path: fetch only PI-linked challans (~1s vs ~16s)
        const applyChallanFilters = (q) => {
          let out = q;
          if (filters.status) out = out.eq('status', filters.status);
          if (filters.receivedStatus) out = out.eq('received_status', filters.receivedStatus);
          if (filters.dateFrom) out = out.gte('challan_date', dayStartIso(filters.dateFrom));
          if (filters.dateTo) out = out.lte('challan_date', dayEndIso(filters.dateTo));
          return out;
        };
        const applyJoinedChallanFilters = (q) => {
          let out = q;
          if (filters.status) out = out.eq('challans.status', filters.status);
          if (filters.receivedStatus) out = out.eq('challans.received_status', filters.receivedStatus);
          if (filters.dateFrom) out = out.gte('challans.challan_date', dayStartIso(filters.dateFrom));
          if (filters.dateTo) out = out.lte('challans.challan_date', dayEndIso(filters.dateTo));
          return out;
        };

        const [pisRes, allPiItems, hdrCh, nullHdrCis] = await Promise.all([
          supabase.from('proforma_invoices').select('id, pi_number, status, challan_ids').neq('status', 'CANCELLED'),
          fetchAllParallel((withCount) =>
            supabase.from('proforma_invoice_items').select('id, pi_id, item_id', withCount ? { count: 'exact' } : undefined).order('id')
          ),
          fetchAllParallel((withCount) =>
            applyChallanFilters(
              supabase.from('challans').select(challanSelect, withCount ? { count: 'exact' } : undefined).not('pi_id', 'is', null)
            ).order('challan_date', { ascending: false }).order('id', { ascending: false })
          ),
          fetchAllParallel((withCount) =>
            applyJoinedChallanFilters(
              supabase.from('challan_items')
                .select('challan_id, item_id, pi_item_id, challans!inner(id, pi_id, status, received_status, challan_date)', withCount ? { count: 'exact' } : undefined)
                .is('challans.pi_id', null)
            ).order('id')
          ),
        ]);

        const activePis = pisRes.data || [];
        const activePiIds = new Set(activePis.map(p => Number(p.id)));
        const activePiItemIds = new Set();
        const piItemsByInvItem = new Map();
        for (const r of allPiItems) {
          if (!activePiIds.has(Number(r.pi_id))) continue;
          activePiItemIds.add(Number(r.id));
          if (!r.item_id) continue;
          const k = Number(r.item_id);
          if (!piItemsByInvItem.has(k)) piItemsByInvItem.set(k, []);
          piItemsByInvItem.get(k).push(r);
        }

        const hdrSet = new Set(hdrCh.map(c => Number(c.id)));
        const extraIds = new Set();
        for (const p of activePis) {
          if (Array.isArray(p.challan_ids)) {
            for (const cid of p.challan_ids) {
              const n = Number(cid);
              if (n && !hdrSet.has(n)) extraIds.add(n);
            }
          }
        }
        for (const r of nullHdrCis) {
          const cid = Number(r.challan_id);
          if (hdrSet.has(cid)) continue;
          if (r.pi_item_id && activePiItemIds.has(Number(r.pi_item_id))) extraIds.add(cid);
          else if (!r.pi_item_id && r.item_id && piItemsByInvItem.get(Number(r.item_id))?.length === 1) extraIds.add(cid);
        }

        let extraCh = [];
        if (extraIds.size > 0) {
          const idList = Array.from(extraIds);
          const chunks = [];
          for (let i = 0; i < idList.length; i += 200) {
            chunks.push(
              applyChallanFilters(
                supabase.from('challans').select(challanSelect).in('id', idList.slice(i, i + 200))
              )
            );
          }
          const resList = await Promise.all(chunks);
          for (const res of resList) {
            if (res.error) throw res.error;
            if (res.data) extraCh.push(...res.data);
          }
        }

        const mergedMap = new Map();
        for (const c of [...hdrCh, ...extraCh]) mergedMap.set(Number(c.id), c);
        data = Array.from(mergedMap.values()).sort((a, b) => {
          const diff = new Date(b.challan_date || 0) - new Date(a.challan_date || 0);
          return diff !== 0 ? diff : Number(b.id) - Number(a.id);
        });
        enrichChallansFromLookup(data, activePis, allPiItems);
      } else {
        let query = supabase.from('challans').select(challanSelect).order('challan_date', { ascending: false });

        if (filters.status) query = query.eq('status', filters.status);
        if (filters.receivedStatus) query = query.eq('received_status', filters.receivedStatus);
        if (filters.dateFrom) query = query.gte('challan_date', dayStartIso(filters.dateFrom));
        if (filters.dateTo) query = query.lte('challan_date', dayEndIso(filters.dateTo));

        data = await fetchAllRows(query, { limit: filters.limit });
        await enrichChallansWithMultiPiCloud(supabase, data || []);
      }

      let result = (data || []).map(c => {
        const ci = c.challan_items || [];
        return normalizeChallanTruck({
          ...c,
          created_by_name: c.users?.full_name,
          item_count: ci.length,
          total_quantity: ci.reduce((sum, item) => sum + (item.quantity || 0), 0),
          total_received_quantity: ci.reduce((sum, item) => sum + (Number(item.received_quantity) || 0), 0),
          item_names: ci.map(item => item.items?.name).filter(Boolean).join(', '),
          buyer_names: [...new Set(ci.map(item => item.items?.buyer_name).filter(Boolean))].join(', '),
          style_names: [...new Set(ci.map(item => item.items?.style_name).filter(Boolean))].join(', '),
          order_numbers: [...new Set(ci.map(item => item.items?.order_number).filter(Boolean))].join(', '),
          purchase_nos: [...new Set(ci.map(item => item.items?.purchase_no).filter(Boolean))].join(', ')
        });
      }).filter(c => matchesScope(c.is_subcontract, filters));

      if (filters.onlyWithPi) {
        result = result.filter(c => c.pi_id != null || (Array.isArray(c.pi_ids) && c.pi_ids.length > 0));
      }
      if (filters.piId) {
        const targetPid = Number(filters.piId);
        result = result.filter(c => Number(c.pi_id) === targetPid || (Array.isArray(c.pi_ids) && c.pi_ids.includes(targetPid)));
      }

      // In-memory filtering for deep joins
      if (filters.search || filters.styleName || filters.orderNumber || filters.purchaseNo || filters.buyerName) {
        result = result.filter(c => {
          const ci = c.challan_items || [];
          let match = true;
          if (filters.search) {
            const s = filters.search.toLowerCase();
            const matchSearch = c.challan_number?.toLowerCase().includes(s) || 
                                c.receiver_name?.toLowerCase().includes(s) ||
                                c.truck_number?.toLowerCase().includes(s) ||
                                c.pi_numbers_label?.toLowerCase().includes(s) ||
                                c.pi_number?.toLowerCase().includes(s) ||
                                ci.some(item => item.items?.name?.toLowerCase().includes(s) || 
                                                item.items?.style_name?.toLowerCase().includes(s) || 
                                                item.items?.order_number?.toLowerCase().includes(s) || 
                                                item.items?.purchase_no?.toLowerCase().includes(s));
            if (!matchSearch) match = false;
          }
          if (filters.styleName && !ci.some(item => item.items?.style_name === filters.styleName)) match = false;
          if (filters.orderNumber && !ci.some(item => item.items?.order_number === filters.orderNumber)) match = false;
          if (filters.purchaseNo && !ci.some(item => item.items?.purchase_no === filters.purchaseNo)) match = false;
          if (filters.buyerName && !ci.some(item => item.items?.buyer_name === filters.buyerName)) match = false;
          return match;
        });
      }
      if (filters.excludeUsedInGatePass) {
        const GatePassRepo = require('./gate-passes');
        const usedIds = await GatePassRepo.getUsedChallanIds();
        result = result.filter(c => !usedIds.includes(c.id));
      }
      return result;

    }

    let where = []; let params = [];
    if (filters.status) { where.push('c.status = ?'); params.push(filters.status); }
    if (filters.search) { 
      where.push('(c.challan_number LIKE ? OR c.receiver_name LIKE ? OR c.truck_number LIKE ? OR c.notes LIKE ? OR EXISTS (SELECT 1 FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id AND (i.name LIKE ? OR i.style_name LIKE ? OR i.order_number LIKE ? OR i.purchase_no LIKE ?)))'); 
      const s = `%${filters.search}%`; params.push(s, s, s, s, s, s, s, s); 
    }
    if (filters.styleName) {
      where.push('EXISTS (SELECT 1 FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id AND i.style_name = ?)');
      params.push(filters.styleName);
    }
    if (filters.orderNumber) {
      where.push('EXISTS (SELECT 1 FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id AND i.order_number = ?)');
      params.push(filters.orderNumber);
    }
    if (filters.purchaseNo) {
      where.push('EXISTS (SELECT 1 FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id AND i.purchase_no = ?)');
      params.push(filters.purchaseNo);
    }
    if (filters.buyerName) {
      where.push('EXISTS (SELECT 1 FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id AND i.buyer_name = ?)');
      params.push(filters.buyerName);
    }
    if (filters.dateFrom && filters.dateFrom.trim()) { where.push('datetime(c.challan_date) >= ?'); params.push(dayStartSql(filters.dateFrom)); }
    if (filters.dateTo && filters.dateTo.trim()) { where.push("datetime(c.challan_date) <= ?"); params.push(dayEndSql(filters.dateTo)); }
    
    if (filters.excludeUsedInGatePass) {
      const GatePassRepo = require('./gate-passes');
      const usedIds = await GatePassRepo.getUsedChallanIds();
      if (usedIds.length > 0) {
        where.push(`c.id NOT IN (${usedIds.join(',')})`);
      }
    }

    if (filters.receivedStatus) {
      where.push('c.received_status = ?');
      params.push(filters.receivedStatus);
    }
    if (filters.piId) {
      where.push('c.pi_id = ?');
      params.push(filters.piId);
    }
    if (filters.onlyWithPi) {
      where.push('c.pi_id IS NOT NULL');
    }

    const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const limit = Number(filters.limit) || -1; // -1 = no limit in SQLite
    return dbPrepare(`SELECT c.*, u.full_name as created_by_name, pi.pi_number,
      (SELECT COUNT(*) FROM challan_items ci WHERE ci.challan_id = c.id) as item_count, 
      (SELECT COALESCE(SUM(ci.quantity), 0) FROM challan_items ci WHERE ci.challan_id = c.id) as total_quantity,
      (SELECT COALESCE(SUM(ci.received_quantity), 0) FROM challan_items ci WHERE ci.challan_id = c.id) as total_received_quantity,
      (SELECT GROUP_CONCAT(i.name, ', ') FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id) as item_names,
      (SELECT GROUP_CONCAT(DISTINCT i.buyer_name) FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id) as buyer_names,
      (SELECT GROUP_CONCAT(DISTINCT i.style_name) FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id) as style_names,
      (SELECT GROUP_CONCAT(DISTINCT i.order_number) FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id) as order_numbers,
      (SELECT GROUP_CONCAT(DISTINCT i.purchase_no) FROM challan_items ci JOIN items i ON ci.item_id = i.id WHERE ci.challan_id = c.id) as purchase_nos,
      (SELECT GROUP_CONCAT(DISTINCT pi2.pi_number) FROM challan_items ci LEFT JOIN proforma_invoice_items pii ON ci.pi_item_id = pii.id LEFT JOIN proforma_invoices pi2 ON pii.pi_id = pi2.id WHERE ci.challan_id = c.id AND pi2.pi_number IS NOT NULL) as item_pi_numbers_csv
      FROM challans c 
      LEFT JOIN users u ON c.created_by = u.id 
      LEFT JOIN proforma_invoices pi ON c.pi_id = pi.id
      ${w} ORDER BY c.challan_date DESC LIMIT ${limit}`).all(...params)
      .map(r => {
        const nums = [...new Set([r.pi_number, ...(r.item_pi_numbers_csv ? r.item_pi_numbers_csv.split(',') : [])].filter(Boolean))];
        r.pi_numbers = nums;
        r.pi_numbers_label = nums.join(', ');
        return normalizeChallanTruck(r);
      })
      .filter(c => matchesScope(c.is_subcontract, filters));
  },

  async getDetailedHistory(filters = {}) {
    const limitCount = Number(filters.limit) || Infinity;
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      let query = supabase.from('challan_items').select(`
        id, quantity, unit, notes, challan_id,
        challans!inner(challan_number, challan_date, receiver_name, notes, status, created_at, users!challans_created_by_fkey(full_name)),
        items!inner(*, categories(name))
      `);

      if (filters.status) query = query.eq('challans.status', filters.status);
      if (filters.dateFrom) query = query.gte('challans.challan_date', dayStartIso(filters.dateFrom));
      if (filters.dateTo) query = query.lte('challans.challan_date', dayEndIso(filters.dateTo));
      if (filters.receiverName) query = query.ilike('challans.receiver_name', `%${filters.receiverName}%`);
      if (filters.buyerName) query = query.eq('items.buyer_name', filters.buyerName);
      if (filters.styleName) query = query.eq('items.style_name', filters.styleName);
      if (filters.orderNumber) query = query.eq('items.order_number', filters.orderNumber);
      if (filters.purchaseNo) query = query.eq('items.purchase_no', filters.purchaseNo);
      if (filters.categoryId) query = query.eq('items.category_id', filters.categoryId);

      // Sorting by the parent challan is not possible in the query, so read all rows, sort, then cut
      let data = await fetchAllRows(query);
      data = data.filter(row => matchesScope(isSubcontractChallan(row.challans), filters));
      data.sort((a, b) => (new Date(b.challans.challan_date || 0) - new Date(a.challans.challan_date || 0)) || (b.id - a.id));
      if (!filters.search) data = data.slice(0, limitCount);

      const totalMap = await fetchShippedTotals(supabase, data.map(r => r.items.id));

      let result = data.map(row => {
        const item = row.items;
        const challan = normalizeChallanTruck({ ...row.challans });
        const total_shipped = totalMap[item.id] || 0;
        return {
          id: row.id,
          challan_id: row.challan_id,
          item_id: item.id,
          item_code: item.item_code,
          challan_number: challan.challan_number,
          challan_date: challan.challan_date,
          receiver_name: challan.receiver_name,
          truck_number: challan.truck_number,
          track_number: challan.truck_number,
          status: challan.status,
          created_by_name: challan.users?.full_name,
          item_name: item.name,
          category_name: item.categories?.name,
          buyer_name: item.buyer_name,
          style_name: item.style_name,
          order_number: item.order_number,
          purchase_no: item.purchase_no,
          size: item.size,
          color: item.color,
          order_quantity: item.order_quantity,
          unit_price: item.unit_price,
          currency: item.currency,
          shipped_quantity: row.quantity,
          unit: row.unit,
          total_shipped,
          balance: (item.order_quantity || 0) - total_shipped,
          is_subcontract: challan.is_subcontract
        };
      }).filter(r => matchesScope(r.is_subcontract, filters));

      if (filters.search) {
        const s = filters.search.toLowerCase();
        result = result.filter(r => 
          r.challan_number?.toLowerCase().includes(s) ||
          r.receiver_name?.toLowerCase().includes(s) ||
          r.item_name?.toLowerCase().includes(s) ||
          r.style_name?.toLowerCase().includes(s) ||
          r.order_number?.toLowerCase().includes(s) ||
          r.purchase_no?.toLowerCase().includes(s)
        ).slice(0, limitCount);
      }

      return result;
    }


    let where = []; let params = [];
    if (filters.status) { where.push('c.status = ?'); params.push(filters.status); }
    if (filters.dateFrom) { where.push('datetime(c.challan_date) >= ?'); params.push(dayStartSql(filters.dateFrom)); }
    if (filters.dateTo) { where.push('datetime(c.challan_date) <= ?'); params.push(dayEndSql(filters.dateTo)); }
    if (filters.receiverName) { where.push('c.receiver_name LIKE ?'); params.push(`%${filters.receiverName}%`); }
    if (filters.buyerName) { where.push('i.buyer_name = ?'); params.push(filters.buyerName); }
    if (filters.styleName) { where.push('i.style_name = ?'); params.push(filters.styleName); }
    if (filters.orderNumber) { where.push('i.order_number = ?'); params.push(filters.orderNumber); }
    if (filters.purchaseNo) { where.push('i.purchase_no = ?'); params.push(filters.purchaseNo); }
    if (filters.categoryId) { where.push('i.category_id = ?'); params.push(filters.categoryId); }
    if (filters.search) {
      where.push('(c.challan_number LIKE ? OR c.receiver_name LIKE ? OR i.name LIKE ? OR i.style_name LIKE ? OR i.order_number LIKE ? OR i.purchase_no LIKE ?)');
      const s = `%${filters.search}%`; params.push(s, s, s, s, s, s);
    }
    
    if (filters.excludeUsedInGatePass) {
       const GatePassRepo = require('./gate-passes');
       const usedIds = await GatePassRepo.getUsedChallanIds();
       if (usedIds.length > 0) {
         where.push(`c.id NOT IN (${usedIds.join(',')})`);
       }
    }

    const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `
      SELECT 
        ci.id as id, ci.challan_id, ci.quantity as shipped_quantity, ci.unit as unit,
        c.challan_number as challan_number, c.challan_date as challan_date, c.receiver_name as receiver_name, c.status as status, c.notes as challan_notes,
        u.full_name as created_by_name,
        i.name as item_name, i.id as item_id, i.item_code as item_code, i.style_name as style_name, i.order_number as order_number, i.purchase_no as purchase_no, i.order_quantity as order_quantity, i.size as size, i.color as color, i.buyer_name as buyer_name, i.unit_price as unit_price, i.currency as currency,
        cat.name as category_name,
        (SELECT COALESCE(SUM(ci2.quantity), 0) FROM challan_items ci2 JOIN challans c2 ON ci2.challan_id = c2.id WHERE ci2.item_id = i.id AND c2.status = 'ACTIVE') as total_shipped
      FROM challan_items ci
      JOIN challans c ON ci.challan_id = c.id
      JOIN items i ON ci.item_id = i.id
      LEFT JOIN categories cat ON i.category_id = cat.id
      LEFT JOIN users u ON c.created_by = u.id
      ${w}
      ORDER BY c.challan_date DESC, ci.id DESC
    `;
    const results = dbPrepare(sql).all(...params);
    return results
      .filter(r => matchesScope(isSubcontractChallan({ challan_number: r.challan_number, notes: r.challan_notes }), filters))
      .map(r => ({
        ...r,
        balance: (r.order_quantity || 0) - r.total_shipped
      }))
      .slice(0, limitCount);
  },


  async getByNumber(number) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const { data: challan, error } = await supabase.from('challans').select(`
        *,
        created_by_user:users!challans_created_by_fkey (full_name),
        cancelled_by_user:users!challans_cancelled_by_fkey (full_name)
      `).eq('challan_number', number).maybeSingle();
      
      if (error) throw error;

      if (challan) {
        challan.created_by_name = challan.created_by_user?.full_name;
        challan.cancelled_by_name = challan.cancelled_by_user?.full_name;
        
        const { data: itemsData, error: itemsError } = await supabase.from('challan_items').select(`
          *,
          items (*)
        `).eq('challan_id', challan.id);
        
        if (itemsError) throw itemsError;

        // Optimize: Batch fetch shipped totals
        const itemIds = (itemsData || []).map(ci => ci.item_id);
        const totalMap = await fetchShippedTotals(supabase, itemIds);

        challan.items = (itemsData || []).map(ci => {
          const item = ci.items || {};
          const total_shipped = totalMap[ci.item_id] || 0;

          return {
            ...ci,
            item_name: item.name,
            item_code: item.item_code,
            size: item.size,
            color: item.color,
            buyer_name: item.buyer_name,
            style_name: item.style_name,
            purchase_no: item.purchase_no,
            order_quantity: item.order_quantity,
            current_stock: item.current_stock,
            order_number: item.order_number,
            unit_price: item.unit_price,
            currency: item.currency,
            total_shipped
          };
        });
        await enrichChallansWithMultiPiCloud(supabase, challan);
      }

      return normalizeChallanTruck(challan);
    }

    const challan = dbPrepare(`SELECT c.*, u.full_name as created_by_name, u2.full_name as cancelled_by_name, pi.pi_number FROM challans c LEFT JOIN users u ON c.created_by = u.id LEFT JOIN users u2 ON c.cancelled_by = u2.id LEFT JOIN proforma_invoices pi ON c.pi_id = pi.id WHERE c.challan_number = ?`).get(number);
    if (challan) {
      challan.items = dbPrepare(`
        SELECT ci.*, i.name as item_name, i.item_code, i.size, i.color, i.buyer_name, i.style_name, i.purchase_no, i.order_quantity, i.current_stock, i.order_number, i.unit_price, i.currency,
        pii.pi_id as item_pi_id, pi2.pi_number as item_pi_number,
        (SELECT COALESCE(SUM(ci2.quantity), 0) FROM challan_items ci2 JOIN challans c2 ON ci2.challan_id = c2.id WHERE ci2.item_id = ci.item_id AND c2.status = 'ACTIVE') as total_shipped
        FROM challan_items ci 
        JOIN items i ON ci.item_id = i.id 
        LEFT JOIN proforma_invoice_items pii ON ci.pi_item_id = pii.id
        LEFT JOIN proforma_invoices pi2 ON pii.pi_id = pi2.id
        WHERE ci.challan_id = ? 
        ORDER BY ci.id
      `).all(challan.id);
      const nums = [...new Set([challan.pi_number, ...challan.items.map(it => it.item_pi_number)].filter(Boolean))];
      challan.pi_numbers = nums;
      challan.pi_numbers_label = nums.join(', ');
    }
    return normalizeChallanTruck(challan);
  },

  async getById(id) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const { data: challan, error } = await supabase.from('challans').select(`
        *,
        created_by_user:users!challans_created_by_fkey (full_name),
        cancelled_by_user:users!challans_cancelled_by_fkey (full_name)
      `).eq('id', id).single();
      
      if (error) throw error;

      if (challan) {
        challan.created_by_name = challan.created_by_user?.full_name;
        challan.cancelled_by_name = challan.cancelled_by_user?.full_name;
        
        const { data: itemsData, error: itemsError } = await supabase.from('challan_items').select(`
          *,
          items (*)
        `).eq('challan_id', id);
        
        if (itemsError) throw itemsError;

        // Optimize: Batch fetch shipped totals
        const itemIds = (itemsData || []).map(ci => ci.item_id);
        const totalMap = await fetchShippedTotals(supabase, itemIds);

        challan.items = (itemsData || []).map(ci => {
          const item = ci.items || {};
          const total_shipped = totalMap[ci.item_id] || 0;

          return {
            ...ci,
            item_name: item.name,
            item_code: item.item_code,
            size: item.size,
            color: item.color,
            buyer_name: item.buyer_name,
            style_name: item.style_name,
            purchase_no: item.purchase_no,
            order_quantity: item.order_quantity,
            current_stock: item.current_stock,
            order_number: item.order_number,
            unit_price: item.unit_price,
            currency: item.currency,
            total_shipped
          };
        });
        await enrichChallansWithMultiPiCloud(supabase, challan);
      }

      return normalizeChallanTruck(challan);
    }

    const challan = dbPrepare(`SELECT c.*, u.full_name as created_by_name, u2.full_name as cancelled_by_name, pi.pi_number FROM challans c LEFT JOIN users u ON c.created_by = u.id LEFT JOIN users u2 ON c.cancelled_by = u2.id LEFT JOIN proforma_invoices pi ON c.pi_id = pi.id WHERE c.id = ?`).get(id);
    if (challan) {
      challan.items = dbPrepare(`
        SELECT ci.*, i.name as item_name, i.item_code, i.size, i.color, i.buyer_name, i.style_name, i.purchase_no, i.order_quantity, i.current_stock, i.order_number, i.unit_price, i.currency,
        pii.pi_id as item_pi_id, pi2.pi_number as item_pi_number,
        (SELECT COALESCE(SUM(ci2.quantity), 0) FROM challan_items ci2 JOIN challans c2 ON ci2.challan_id = c2.id WHERE ci2.item_id = ci.item_id AND c2.status = 'ACTIVE') as total_shipped
        FROM challan_items ci 
        JOIN items i ON ci.item_id = i.id 
        LEFT JOIN proforma_invoice_items pii ON ci.pi_item_id = pii.id
        LEFT JOIN proforma_invoices pi2 ON pii.pi_id = pi2.id
        WHERE ci.challan_id = ? 
        ORDER BY ci.id
      `).all(id);
      const nums = [...new Set([challan.pi_number, ...challan.items.map(it => it.item_pi_number)].filter(Boolean))];
      challan.pi_numbers = nums;
      challan.pi_numbers_label = nums.join(', ');
    }
    return normalizeChallanTruck(challan);
  },

  async create({ challanNumber, receiverName, receiverContact, receiverAddress, truckNumber, truck_number, trackNumber, track_number, notes, challanDate, createdBy, items, piId, pi_id, isSubcontract }) {
    let linkedPiId = piId || pi_id || null;
    const isSub = Boolean(isSubcontract || /^SC-/i.test(challanNumber || ''));
    const rawTruck = String(truckNumber ?? truck_number ?? trackNumber ?? track_number ?? '').replace(/[\[\]\r\n]/g, '').trim() || null;
    const encodedNotes = encodeChallanNotesWithTruck(notes, rawTruck, isSub);
    const cleanNotes = encodeSubcontractText(stripTruckTag(notes), isSub);
    // Check for duplicate challan number
    if (isCloudEnabled()) {
      const { data: existing } = await getSupabase().from('challans').select('id').eq('challan_number', challanNumber).single();
      if (existing) throw new Error(`Challan number ${challanNumber} already exists`);
    } else {
      const existing = dbPrepare(`SELECT id FROM challans WHERE challan_number = ?`).get(challanNumber);
      if (existing) throw new Error(`Challan number ${challanNumber} already exists`);
    }

    if (isCloudEnabled()) {
      const supabase = getSupabase();

      // Resolve multi-PI item mappings across ALL active (non-CANCELLED) PIs
      const { primaryPiId, affectedPiIds, resolvedItems } = await resolveMultiPiForItemsCloud(supabase, items, linkedPiId);
      linkedPiId = primaryPiId;

      const insertObj = {
        challan_number: challanNumber,
        receiver_name: receiverName,
        receiver_contact: receiverContact || null,
        receiver_address: receiverAddress || null,
        notes: encodedNotes || null,
        challan_date: challanDate,
        created_by: createdBy
      };
      if (linkedPiId) {
        insertObj.pi_id = linkedPiId;
        insertObj.received_status = 'PENDING';
      }

      let challan = null;
      if (rawTruck) {
        const { data: withTruckCol, error: truckColErr } = await supabase
          .from('challans')
          .insert([{ ...insertObj, truck_number: rawTruck }])
          .select()
          .single();
        if (!truckColErr && withTruckCol) {
          challan = withTruckCol;
        } else if (truckColErr && !/truck_number/i.test(truckColErr.message || '')) {
          throw truckColErr;
        }
      }
      if (!challan) {
        const { data: fallbackChallan, error } = await supabase.from('challans').insert([insertObj]).select().single();
        if (error) throw error;
        challan = fallbackChallan;
      }
      
      const challanItems = resolvedItems.map(item => {
        const itemId = item.itemId || item.item_id;
        const obj = {
          challan_id: challan.id,
          item_id: itemId,
          quantity: item.quantity,
          unit: item.unit,
          notes: item.notes || null
        };
        if (item.resolvedPiItemId) obj.pi_item_id = item.resolvedPiItemId;
        if (linkedPiId || affectedPiIds.length > 0) obj.received_quantity = 0;
        return obj;
      });
      
      const { error: itemsError } = await supabase.from('challan_items').insert(challanItems);
      if (itemsError) {
        // Rollback the orphaned challan since items failed to insert
        await supabase.from('challans').delete().eq('id', challan.id);
        throw itemsError;
      }
      
      if (affectedPiIds.length > 0) {
        await syncAffectedPisCloud(supabase, affectedPiIds);
      }

      return challan.id;
    }

    // Policy: SQLite local mode multi-PI resolution across all non-CANCELLED PIs
    const localAffectedPiIds = new Set();
    if (linkedPiId) localAffectedPiIds.add(Number(linkedPiId));
    const localPiItemsByInvItem = new Map();
    const itemIds = (items || []).map(it => Number(it.itemId || it.item_id)).filter(Boolean);
    if (itemIds.length > 0) {
      try {
        const placeholders = itemIds.map(() => '?').join(',');
        const piRows = dbPrepare(`
          SELECT pii.id as pi_item_id, pii.pi_id, pii.item_id 
          FROM proforma_invoice_items pii 
          JOIN proforma_invoices pi ON pii.pi_id = pi.id 
          WHERE pii.item_id IN (${placeholders}) AND pi.status != 'CANCELLED'
          ORDER BY pi.id DESC
        `).all(...itemIds);
        for (const row of piRows) {
          const k = Number(row.item_id);
          if (!localPiItemsByInvItem.has(k)) localPiItemsByInvItem.set(k, []);
          localPiItemsByInvItem.get(k).push(row);
        }
      } catch (err) {
        console.warn('[ChallansRepo] Error resolving SQLite PIs for challan items:', err.message);
      }
    }

    const resolvedSqliteItems = (items || []).map(item => {
      const itemId = Number(item.itemId || item.item_id);
      let piItemId = item.piItemId || item.pi_item_id || null;
      const candidates = localPiItemsByInvItem.get(itemId) || [];
      if (!piItemId && candidates.length > 0) {
        const preferred = linkedPiId ? candidates.find(c => Number(c.pi_id) === Number(linkedPiId)) : null;
        const chosen = preferred || candidates[0];
        piItemId = chosen.pi_item_id;
        localAffectedPiIds.add(Number(chosen.pi_id));
      } else if (piItemId) {
        const matchRow = candidates.find(c => Number(c.pi_item_id) === Number(piItemId));
        if (matchRow) localAffectedPiIds.add(Number(matchRow.pi_id));
      }
      return { ...item, resolvedPiItemId: piItemId };
    });

    if (!linkedPiId && localAffectedPiIds.size > 0) {
      linkedPiId = Array.from(localAffectedPiIds)[0];
    }

    let r;
    try {
      r = dbPrepare(`INSERT INTO challans (challan_number, receiver_name, receiver_contact, receiver_address, truck_number, notes, challan_date, created_by, pi_id, received_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`).run(
        challanNumber, receiverName, receiverContact||null, receiverAddress||null, rawTruck, cleanNotes||null, challanDate, createdBy, linkedPiId
      );
    } catch (e) {
      r = dbPrepare(`INSERT INTO challans (challan_number, receiver_name, receiver_contact, receiver_address, notes, challan_date, created_by, pi_id, received_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`).run(
        challanNumber, receiverName, receiverContact||null, receiverAddress||null, encodedNotes||null, challanDate, createdBy, linkedPiId
      );
    }
    const challanId = r.lastInsertRowid;
    for (const item of resolvedSqliteItems) {
      const itemId = item.itemId || item.item_id;
      dbPrepare(`INSERT INTO challan_items (challan_id, item_id, quantity, unit, notes, pi_item_id, received_quantity) VALUES (?, ?, ?, ?, ?, ?, 0)`).run(
        challanId, itemId, item.quantity, item.unit, item.notes||null, item.resolvedPiItemId || null
      );
    }

    if (localAffectedPiIds.size > 0) {
      await syncAffectedPisSqlite(Array.from(localAffectedPiIds));
    }

    return challanId;
  },

  async linkToPi(challanId, piId) {
    const parsedChallanId = Number(challanId);
    const parsedPiId = Number(piId);
    if (!parsedChallanId || !parsedPiId) throw new Error('Invalid challanId or piId');

    const FinanceRepo = require('./finance');
    const pi = await FinanceRepo.getById(parsedPiId);
    if (!pi) throw new Error(`PI #${parsedPiId} not found`);

    const challan = await this.getById(parsedChallanId);
    if (!challan) throw new Error(`Challan #${parsedChallanId} not found`);

    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const { error: linkErr } = await supabase.from('challans').update({ pi_id: parsedPiId, updated_at: new Date().toISOString() }).eq('id', parsedChallanId);
      if (linkErr) throw linkErr;

      for (const ci of (challan.items || [])) {
        const matched = (pi.items || []).find(piIt => piIt.item_id === ci.item_id || piIt.id === ci.pi_item_id);
        if (matched) {
          await supabase.from('challan_items').update({ pi_item_id: matched.id }).eq('id', ci.id);
        }
      }

      const { data: allLinked } = await supabase.from('challans').select('id, challan_number').eq('pi_id', parsedPiId).eq('status', 'ACTIVE');
      const ids = (allLinked || []).map(c => c.id);
      const numbers = (allLinked || []).map(c => c.challan_number).join(', ');
      await supabase.from('proforma_invoices').update({ challan_ids: ids, challan_numbers: numbers, updated_at: new Date().toISOString() }).eq('id', parsedPiId);
      await FinanceRepo.checkAndUpdatePiStatus(parsedPiId);
      return { success: true };
    }

    dbPrepare('UPDATE challans SET pi_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(parsedPiId, parsedChallanId);
    for (const ci of (challan.items || [])) {
      const matched = (pi.items || []).find(piIt => piIt.item_id === ci.item_id || piIt.id === ci.pi_item_id);
      if (matched) {
        dbPrepare('UPDATE challan_items SET pi_item_id = ? WHERE id = ?').run(matched.id, ci.id);
      }
    }
    const allLinked = dbPrepare("SELECT id, challan_number FROM challans WHERE pi_id = ? AND status = 'ACTIVE'").all(parsedPiId);
    const ids = allLinked.map(c => c.id);
    const numbers = allLinked.map(c => c.challan_number).join(', ');
    dbPrepare('UPDATE proforma_invoices SET challan_ids = ?, challan_numbers = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(JSON.stringify(ids), numbers, parsedPiId);
    await FinanceRepo.checkAndUpdatePiStatus(parsedPiId);
    return { success: true };
  },

  async receiveChallan(id, receiptData) {
    const { receivedBy, receivedAt, receivedNotes, items } = receiptData;
    const dateVal = receivedAt || new Date().toISOString();

    let finalStatus = receiptData.receivedStatus || 'RECEIVED';
    if (!receiptData.receivedStatus && items && items.some(it => (Number(it.receivedQuantity) || 0) < (Number(it.quantity) || 0))) {
      finalStatus = 'PARTIAL';
    }

    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const fail = (error) => new Error(`Receipt was not saved to the cloud: ${error?.message || 'please try again'}`);
      for (const it of (Array.isArray(items) ? items : [])) {
        const { error } = await supabase.from('challan_items').update({
          received_quantity: Number(it.receivedQuantity) || 0,
          rejection_quantity: Number(it.rejectionQuantity) || 0
        }).eq('id', it.id);
        if (error) throw fail(error);
      }

      const { data: lines, error: linesErr } = await supabase.from('challan_items').select('quantity, received_quantity').eq('challan_id', id);
      if (linesErr) throw fail(linesErr);
      if (lines && lines.length > 0) finalStatus = receiptStatus(lines);

      const { data: updated, error: headErr } = await supabase.from('challans').update({
        received_status: finalStatus,
        received_at: dateVal,
        received_by: receivedBy || 'Recipient',
        received_notes: receivedNotes || null,
        updated_at: new Date().toISOString()
      }).eq('id', id).select('id');
      if (headErr) throw fail(headErr);
      if (!updated || updated.length === 0) throw fail({ message: 'the challan was not found' });

      const cloudAffectedPiIds = await getAffectedPiIdsForChallanCloud(supabase, id);
      if (cloudAffectedPiIds.length > 0) await syncAffectedPisCloud(supabase, cloudAffectedPiIds);
      return { success: true, receivedStatus: finalStatus };
    }

    if (items && Array.isArray(items)) {
      for (const it of items) {
        dbPrepare(`
          UPDATE challan_items 
          SET received_quantity = ?, rejection_quantity = ? 
          WHERE id = ?
        `).run(Number(it.receivedQuantity) || 0, Number(it.rejectionQuantity) || 0, it.id);
      }
    }

    // Determine overall received_status
    const updatedItems = dbPrepare(`SELECT quantity, received_quantity FROM challan_items WHERE challan_id = ?`).all(id);
    if (updatedItems.length > 0) finalStatus = receiptStatus(updatedItems);

    dbPrepare(`
      UPDATE challans 
      SET received_status = ?, received_at = ?, received_by = ?, received_notes = ?, updated_at = CURRENT_TIMESTAMP 
      WHERE id = ?
    `).run(finalStatus, dateVal, receivedBy || 'Recipient', receivedNotes || null, id);

    // Sync all affected PIs (multi-PI aware)
    const sqliteAffectedPiIds = getAffectedPiIdsSqlite(id);
    if (sqliteAffectedPiIds.length > 0) {
      await syncAffectedPisSqlite(sqliteAffectedPiIds);
    }

    return { success: true, receivedStatus: finalStatus };
  },

  async cancel(id, cancelledBy, reason) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const affectedPiIds = await getAffectedPiIdsForChallanCloud(supabase, id);
      // .select() returns the rows actually changed, so a second (racing) cancel reports 0
      const { data: updatedRows, error } = await supabase.from('challans')
        .update({ status: 'CANCELLED', cancelled_by: cancelledBy, cancel_reason: reason, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('status', 'ACTIVE')
        .select('id');
      if (error) throw error;
      const changes = (updatedRows || []).length;
      if (changes === 0) return { changes: 0 };

      if (affectedPiIds.length > 0) {
        await syncAffectedPisCloud(supabase, affectedPiIds);
      }
      return { changes };
    }

    const affectedPiIds = getAffectedPiIdsSqlite(id);
    const result = dbPrepare(`UPDATE challans SET status = 'CANCELLED', cancelled_by = ?, cancel_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'ACTIVE'`).run(cancelledBy, reason, id);
    if (affectedPiIds.length > 0) {
      await syncAffectedPisSqlite(affectedPiIds);
    }
    return result;
  },

  async getNextNumber(prefix = 'KA') {
    const today = new Date();
    const dateStr = today.getFullYear().toString() + (today.getMonth()+1).toString().padStart(2,'0') + today.getDate().toString().padStart(2,'0');
    const pattern = `${prefix}-${dateStr}-%`;
    
    let maxSeq = 0;
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase()
        .from('challans')
        .select('challan_number')
        .ilike('challan_number', pattern);
      
      if (error) throw error;
      (data || []).forEach(r => {
        const seq = seqAfterPrefix(r.challan_number, `${prefix}-${dateStr}-`);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      });
    } else {
      const rows = dbPrepare(`SELECT challan_number FROM challans WHERE challan_number LIKE ?`).all(pattern);
      rows.forEach(r => {
        const seq = seqAfterPrefix(r.challan_number, `${prefix}-${dateStr}-`);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      });
    }

    let nextSeq = maxSeq + 1;
    let finalNumber = `${prefix}-${dateStr}-${nextSeq.toString().padStart(4, '0')}`;

    // Safety loop: ensure this number and its -REJ variant don't exist
    let isUnique = false;
    while (!isUnique) {
      finalNumber = `${prefix}-${dateStr}-${nextSeq.toString().padStart(4, '0')}`;
      let exists = false;
      if (isCloudEnabled()) {
        const { data } = await getSupabase()
          .from('challans')
          .select('id')
          .or(`challan_number.eq.${finalNumber},challan_number.eq.${finalNumber}-REJ`)
          .limit(1);
        if (data && data.length > 0) exists = true;
      } else {
        const row = dbPrepare(`SELECT id FROM challans WHERE challan_number = ? OR challan_number = ?`).get(finalNumber, `${finalNumber}-REJ`);
        if (row) exists = true;
      }

      if (!exists) {
        isUnique = true;
      } else {
        nextSeq++;
      }
    }

    return finalNumber;
  },

  async getTodayCount(filters = {}) {
    if (isCloudEnabled()) {
      const today = require('../../utils/date-range').todayLocal();
      const data = await fetchAllRows(getSupabase()
        .from('challans')
        .select('id, challan_number, notes')
        .gte('challan_date', dayStartIso(today))
        .lte('challan_date', dayEndIso(today)));
      return (data || []).filter(c => matchesScope(isSubcontractChallan(c), filters)).length;
    }
    const todayLocal = require('../../utils/date-range').todayLocal();
    const rows = dbPrepare(`SELECT id, challan_number, notes FROM challans WHERE datetime(challan_date) >= ? AND datetime(challan_date) <= ?`).all(dayStartSql(todayLocal), dayEndSql(todayLocal));
    return rows.filter(c => matchesScope(isSubcontractChallan(c), filters)).length;
  },

  async getRecent(limit = 10, filters = {}) {
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('challans').select(`
        *, users!challans_created_by_fkey (full_name), challan_items(id)
      `).order('created_at', { ascending: false }).limit(Math.max(limit * 4, 50));
      if (error) throw error;
      return (data || [])
        .filter(c => matchesScope(isSubcontractChallan(c), filters))
        .slice(0, limit)
        .map(c => ({
          ...c,
          created_by_name: c.users?.full_name,
          item_count: (c.challan_items || []).length
        }));
    }
    const rows = dbPrepare(`SELECT c.*, u.full_name as created_by_name, (SELECT COUNT(*) FROM challan_items ci WHERE ci.challan_id = c.id) as item_count FROM challans c LEFT JOIN users u ON c.created_by = u.id ORDER BY c.created_at DESC LIMIT ?`).all(Math.max(limit * 4, 50));
    return rows.filter(c => matchesScope(isSubcontractChallan(c), filters)).slice(0, limit);
  },

  async getWaitingForGatePassCount() {
    const GatePassRepo = require('./gate-passes');
    const ApprovalsRepo = require('./approvals');
    
    // 1. Get all active challans that have NO gate pass (confirmed or pending)
    const rows = isCloudEnabled()
      ? await fetchAllRows(getSupabase().from('challans').select('id, challan_number, notes').eq('status', 'ACTIVE'))
      : dbPrepare("SELECT id, challan_number, notes FROM challans WHERE status = 'ACTIVE'").all();
    const allActive = rows.filter(c => matchesScope(isSubcontractChallan(c), {}));
    const usedIds = await GatePassRepo.getUsedChallanIds();
    const activeUnpassedCount = allActive.filter(c => !usedIds.includes(c.id)).length;

    // 2. Count pending challan approvals (each request represents 1 future challan)
    const allPending = await ApprovalsRepo.getAll({ status: 'PENDING' });
    const pendingChallanCount = allPending.filter(a => a.type === 'CREATE_CHALLAN').length;

    // 3. Count challans trapped in pending gate pass approvals
    let challansInPendingGatePass = 0;
    allPending.filter(a => a.type === 'CREATE_GATE_PASS').forEach(a => {
      const ids = a.data?.challanIds || [];
      if (Array.isArray(ids)) challansInPendingGatePass += ids.length;
    });

    return activeUnpassedCount + pendingChallanCount + challansInPendingGatePass;
  },

  async getFieldSuggestions(field, query = '') {
    const validFields = { 'receiverName': 'receiver_name', 'receiverContact': 'receiver_contact', 'receiverAddress': 'receiver_address', 'truckNumber': 'truck_number', 'trackNumber': 'truck_number', 'notes': 'notes' };
    const dbField = validFields[field];
    if (!dbField) return [];

    const SettingsRepo = require('./settings');
    const settings = await SettingsRepo.getAll();
    let blacklistData = settings.suggestion_blacklist || {};
    if (typeof blacklistData === 'string') {
      try { blacklistData = JSON.parse(blacklistData); } catch (e) { blacklistData = {}; }
    }
    const blacklist = (blacklistData && blacklistData[field]) || [];

    let rawResults = [];
    if (field === 'truckNumber' || field === 'trackNumber') {
      const qLower = String(query || '').toLowerCase();
      if (isCloudEnabled()) {
        const { data, error } = await getSupabase()
          .from('challans')
          .select('*')
          .order('challan_date', { ascending: false })
          .limit(300);
        if (!error && Array.isArray(data)) {
          const trucks = new Set();
          data.forEach(r => {
            const norm = normalizeChallanTruck({ ...r });
            if (norm.truck_number && (!qLower || norm.truck_number.toLowerCase().includes(qLower))) {
              trucks.add(norm.truck_number);
            }
          });
          rawResults = [...trucks];
        }
      } else {
        const rows = dbPrepare(`SELECT * FROM challans ORDER BY challan_date DESC LIMIT 300`).all();
        const trucks = new Set();
        rows.forEach(r => {
          const norm = normalizeChallanTruck({ ...r });
          if (norm.truck_number && (!qLower || norm.truck_number.toLowerCase().includes(qLower))) {
            trucks.add(norm.truck_number);
          }
        });
        rawResults = [...trucks];
      }
      return rawResults.filter(val => !blacklist.includes(val)).sort().slice(0, 15);
    }

    if (isCloudEnabled()) {
      const { data, error } = await getSupabase()
        .from('challans')
        .select(dbField)
        .ilike(dbField, `%${query}%`)
        .not(dbField, 'is', null)
        .neq(dbField, '')
        .limit(30);
      if (error) throw error;
      rawResults = [...new Set(data.map(r => r[dbField]))];
    } else {
      const s = `%${query}%`;
      const results = dbPrepare(`SELECT DISTINCT ${dbField} as value FROM challans WHERE ${dbField} LIKE ? AND ${dbField} IS NOT NULL AND TRIM(${dbField}) != '' ORDER BY ${dbField} ASC LIMIT 30`).all(s);
      rawResults = results.map(r => r.value);
    }
    
    return rawResults.filter(val => !blacklist.includes(val)).sort().slice(0, 15);
  },

  async getAllTotalDelivered() {
    if (isCloudEnabled()) {
      const data = await fetchAllRows(getSupabase()
        .from('challan_items')
        .select('item_id, quantity, challans!inner(status)')
        .eq('challans.status', 'ACTIVE'));
      const map = {};
      (data || []).forEach(d => {
        map[d.item_id] = (map[d.item_id] || 0) + d.quantity;
      });
      return map;
    }
    const rows = dbPrepare(`
      SELECT ci.item_id, SUM(ci.quantity) as total 
      FROM challan_items ci 
      JOIN challans c ON ci.challan_id = c.id 
      WHERE c.status = 'ACTIVE' 
      GROUP BY ci.item_id
    `).all();
    const map = {};
    rows.forEach(r => map[r.item_id] = r.total);
    return map;
  },

  async getTotalDelivered(itemId) {
    if (isCloudEnabled()) {
      const data = await fetchAllRows(getSupabase()
        .from('challan_items')
        .select('quantity, challans!inner(status)')
        .eq('item_id', itemId)
        .eq('challans.status', 'ACTIVE'));
      return (data || []).reduce((sum, d) => sum + d.quantity, 0);
    }
    const r = dbPrepare(`
      SELECT COALESCE(SUM(ci.quantity), 0) as total 
      FROM challan_items ci 
      JOIN challans c ON ci.challan_id = c.id 
      WHERE ci.item_id = ? AND c.status = 'ACTIVE'
    `).get(itemId);
    return r ? r.total : 0;
  },

  async clearChallanHistory() {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const run = async (query) => { const { error } = await query; if (error) throw error; };
      await run(supabase.from('gate_passes').delete().neq('id', 0));
      // Stock history of challans goes too, so it stays consistent. It points at the challans, so it goes first.
      await run(supabase.from('proforma_invoice_items').update({ challan_id: null }).not('challan_id', 'is', null));
      await run(supabase.from('stock_transactions').delete().not('challan_id', 'is', null));
      await run(supabase.from('challan_items').delete().neq('id', 0));
      await run(supabase.from('challans').delete().neq('id', 0));
      return true;
    }

    const db = require('../connection').getDb();
    db.run('DELETE FROM gate_passes');
    // Child rows first: foreign keys are enforced in local mode
    db.run('DELETE FROM stock_transactions WHERE challan_id IS NOT NULL');
    db.run('UPDATE proforma_invoice_items SET challan_id = NULL WHERE challan_id IS NOT NULL');
    db.run('DELETE FROM challan_items');
    db.run('DELETE FROM challans');
    db.run("DELETE FROM sqlite_sequence WHERE name IN ('challans', 'challan_items', 'gate_passes')");
    require('../connection').saveDatabase();
    return true;
  },

  async clearAllData() {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      await supabase.from('gate_passes').delete().neq('id', 0);
      await supabase.from('audit_logs').delete().neq('id', 0);
      await supabase.from('approvals').delete().neq('id', 0);
      await supabase.from('stock_transactions').delete().neq('id', 0);
      await supabase.from('challan_items').delete().neq('id', 0);
      await supabase.from('challans').delete().neq('id', 0);
      await supabase.from('items').delete().neq('id', 0);
      await supabase.from('buyers').delete().neq('id', 0);
      await supabase.from('suppliers').delete().neq('id', 0);
      await supabase.from('categories').delete().neq('id', 0);
      return true;
    }

    const db = require('../connection').getDb();
    // This maintenance wipe intentionally leaves issues/requisitions/PIs in place, so foreign
    // keys are switched off for its duration (same result as before keys were enforced).
    db.run('PRAGMA foreign_keys = OFF');
    try {
      db.run('DELETE FROM gate_passes');
      db.run('DELETE FROM approvals');
      db.run('DELETE FROM stock_transactions');
      db.run('DELETE FROM challan_items');
      db.run('DELETE FROM challans');
      db.run('DELETE FROM items');
      db.run('DELETE FROM buyers');
      db.run('DELETE FROM suppliers');
      db.run('DELETE FROM categories');
      db.run('DELETE FROM audit_logs');
      db.run("DELETE FROM sqlite_sequence WHERE name IN ('challans', 'challan_items', 'items', 'gate_passes', 'stock_transactions', 'approvals')");
    } finally {
      db.run('PRAGMA foreign_keys = ON');
    }
    require('../connection').saveDatabase();
    return true;
  },

  async delete(id) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const affectedPiIds = await getAffectedPiIdsForChallanCloud(supabase, id);
      const run = async (query) => { const { data, error } = await query; if (error) throw error; return data; };
      await run(supabase.from('proforma_invoice_items').update({ challan_id: null }).eq('challan_id', id));
      await run(supabase.from('stock_transactions').delete().eq('challan_id', id));
      await run(supabase.from('challan_items').delete().eq('challan_id', id));
      const deleted = await run(supabase.from('challans').delete().eq('id', id).select('id'));
      if (!deleted || deleted.length === 0) throw new Error('Challan not found or already deleted');

      if (affectedPiIds.length > 0) {
        await syncAffectedPisCloud(supabase, affectedPiIds);
      }
      return true;
    }

    const affectedPiIds = getAffectedPiIdsSqlite(id);
    const db = require('../connection').getDb();
    db.run('DELETE FROM stock_transactions WHERE challan_id = ?', [id]);
    db.run('UPDATE proforma_invoice_items SET challan_id = NULL WHERE challan_id = ?', [id]);
    db.run('DELETE FROM challan_items WHERE challan_id = ?', [id]);
    db.run('DELETE FROM challans WHERE id = ?', [id]);
    require('../connection').saveDatabase();

    if (affectedPiIds.length > 0) {
      await syncAffectedPisSqlite(affectedPiIds);
    }
    return true;
  }
};

module.exports = ChallansRepo;
