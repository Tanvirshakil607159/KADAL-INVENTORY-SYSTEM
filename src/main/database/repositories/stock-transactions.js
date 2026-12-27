const { dbPrepare, getSupabase, isCloudEnabled } = require('../connection');
const { dayStartIso, dayEndIso, dayStartSql, dayEndSql, inLocalRange } = require('../../utils/date-range');
const { isSubcontractItem, matchesScope, normalizeItemSubcontract } = require('../../../shared/subcontract-utils');
const { fetchAllRows, orValue } = require('../../utils/cloud-fetch');

// The unfiltered history shows the newest entries; a chosen item or date range is read completely
const RECENT_LIMIT = 1000;
const isBounded = (filters) => Boolean(filters.itemId || filters.dateFrom || filters.dateTo);

const StockTransactionsRepo = {
  async create(data) {
    const TwoSecondsAgo = new Date(Date.now() - 2000).toISOString();
    if (isCloudEnabled()) {
      // Duplicate check: only block if the exact same transaction (same item, type, quantity, stockBefore, stockAfter, reference) was inserted in the last 2 seconds
      let dupQuery = getSupabase()
        .from('stock_transactions')
        .select('id')
        .eq('item_id', data.itemId)
        .eq('type', data.type)
        .eq('quantity', data.quantity)
        .eq('created_by', data.createdBy || null)
        .gte('created_at', TwoSecondsAgo);

      if (data.stockBefore !== undefined) dupQuery = dupQuery.eq('stock_before', data.stockBefore);
      if (data.stockAfter !== undefined) dupQuery = dupQuery.eq('stock_after', data.stockAfter);
      if (data.reference) dupQuery = dupQuery.eq('reference', data.reference);

      const { data: duplicates } = await dupQuery;
        
      if (duplicates && duplicates.length > 0) {
        console.warn(`[StockTransactionsRepo] Duplicate transaction blocked for item ${data.itemId}`);
        return duplicates[0].id;
      }

      const { data: inserted, error } = await getSupabase()
        .from('stock_transactions')
        .insert([{
          item_id: data.itemId,
          type: data.type,
          quantity: data.quantity,
          stock_before: data.stockBefore,
          stock_after: data.stockAfter,
          challan_id: data.challanId || null,
          reference: data.reference || null,
          notes: data.notes || null,
          unit_price: data.unitPrice !== undefined && data.unitPrice !== null ? Number(data.unitPrice) : null,
          currency: data.currency || 'BDT',
          conversion_rate: data.conversionRate ? Number(data.conversionRate) : null,
          created_by: data.createdBy || null
        }])
        .select()
        .single();
      if (error) throw error;
      return inserted.id;
    }

    // Duplicate check for local DB
    const dup = dbPrepare(`SELECT id FROM stock_transactions WHERE item_id = ? AND type = ? AND quantity = ? AND stock_before = ? AND stock_after = ? AND (reference = ? OR (reference IS NULL AND ? IS NULL)) AND (created_by = ? OR (created_by IS NULL AND ? IS NULL)) AND created_at >= ? LIMIT 1`).get(
      data.itemId, data.type, data.quantity, data.stockBefore ?? null, data.stockAfter ?? null, data.reference || null, data.reference || null, data.createdBy || null, data.createdBy || null, TwoSecondsAgo
    );
    
    if (dup) {
      console.warn(`[StockTransactionsRepo] Duplicate local transaction blocked for item ${data.itemId}`);
      return dup.id;
    }

    return dbPrepare(`INSERT INTO stock_transactions (item_id, type, quantity, stock_before, stock_after, challan_id, reference, notes, unit_price, currency, conversion_rate, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      data.itemId, data.type, data.quantity, data.stockBefore, data.stockAfter, data.challanId || null, data.reference || null, data.notes || null, data.unitPrice !== undefined && data.unitPrice !== null ? Number(data.unitPrice) : null, data.currency || 'BDT', data.conversionRate ? Number(data.conversionRate) : null, data.createdBy || null
    ).lastInsertRowid;
  },

  async deleteById(id) {
    if (!id) return;
    if (isCloudEnabled()) {
      const { error } = await getSupabase().from('stock_transactions').delete().eq('id', id);
      if (error) throw error;
      return;
    }
    dbPrepare('DELETE FROM stock_transactions WHERE id = ?').run(id);
  },

  async getAll(filters = {}) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      let query = supabase
        .from('stock_transactions')
        .select(`
          *,
          items (
            name, item_code, unit, unit_price, currency, notes,
            style_name, purchase_no, order_number, order_quantity, size, color, buyer_name
          ),
          users (full_name),
          challans (challan_number)
        `);

      if (filters.itemId) query = query.eq('item_id', filters.itemId);
      if (filters.type) query = query.eq('type', filters.type);
      if (filters.dateFrom) query = query.gte('created_at', dayStartIso(filters.dateFrom));
      if (filters.dateTo) query = query.lte('created_at', dayEndIso(filters.dateTo));

      const data = await fetchAllRows(query.order('created_at', { ascending: false }), {
        limit: isBounded(filters) ? undefined : RECENT_LIMIT,
      });

      const mapped = data.map(st => ({
        ...st,
        item_name: st.items?.name,
        item_code: st.items?.item_code,
        item_unit: st.items?.unit,
        unit_price: st.unit_price !== null && st.unit_price !== undefined ? st.unit_price : st.items?.unit_price,
        currency: st.currency || st.items?.currency || 'BDT',
        conversion_rate: st.conversion_rate !== null && st.conversion_rate !== undefined ? st.conversion_rate : st.items?.conversion_rate,
        style_name: st.items?.style_name,
        purchase_no: st.items?.purchase_no,
        order_number: st.items?.order_number,
        size: st.items?.size,
        color: st.items?.color,
        buyer_name: st.items?.buyer_name,
        created_by_name: st.users?.full_name,
        challan_number: st.challans?.challan_number,
        _item_is_subcontract: isSubcontractItem(st.items),
      }));
      if (filters.itemId) return mapped;
      return mapped.filter(st => matchesScope(st._item_is_subcontract, filters));
    }

    let where = []; let params = [];
    if (filters.itemId) { where.push('st.item_id = ?'); params.push(filters.itemId); }
    if (filters.type) { where.push('st.type = ?'); params.push(filters.type); }
    if (filters.dateFrom) { where.push('datetime(st.created_at) >= ?'); params.push(dayStartSql(filters.dateFrom)); }
    if (filters.dateTo) { where.push("datetime(st.created_at) <= ?"); params.push(dayEndSql(filters.dateTo)); }
    const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = dbPrepare(`SELECT st.*, i.name as item_name, i.item_code, i.notes as item_notes, i.unit as item_unit, COALESCE(st.unit_price, i.unit_price) as unit_price, COALESCE(st.currency, i.currency) as currency, COALESCE(st.conversion_rate, i.conversion_rate) as conversion_rate, i.style_name, i.purchase_no, i.order_number, i.size, i.color, i.buyer_name, u.full_name as created_by_name, ch.challan_number FROM stock_transactions st JOIN items i ON st.item_id = i.id LEFT JOIN users u ON st.created_by = u.id LEFT JOIN challans ch ON st.challan_id = ch.id ${w} ORDER BY st.created_at DESC, st.id DESC LIMIT ${isBounded(filters) ? -1 : RECENT_LIMIT}`).all(...params);
    if (filters.itemId) return rows;
    return rows.filter(r => matchesScope(isSubcontractItem({ item_code: r.item_code, notes: r.item_notes }), filters));
  },

  async getMovementSummary(filters = {}) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();

      // Fetch items first
      let itemsQuery = supabase.from('items').select('*').eq('is_active', true).order('name').order('id');
      if (filters.search) {
        const s = orValue(`%${filters.search}%`);
        itemsQuery = itemsQuery.or(['name', 'item_code', 'style_name', 'order_number', 'purchase_no'].map(col => `${col}.ilike.${s}`).join(','));
      }
      if (filters.styleName) itemsQuery = itemsQuery.eq('style_name', filters.styleName);
      if (filters.orderNumber) itemsQuery = itemsQuery.eq('order_number', filters.orderNumber);
      if (filters.purchaseNo) itemsQuery = itemsQuery.eq('purchase_no', filters.purchaseNo);
      if (filters.buyerName) itemsQuery = itemsQuery.eq('buyer_name', filters.buyerName);
      if (filters.categoryId) itemsQuery = itemsQuery.eq('category_id', filters.categoryId);

      const items = (await fetchAllRows(itemsQuery))
        .map(i => normalizeItemSubcontract(i))
        .filter(i => matchesScope(i.is_subcontract, filters));

      // Fetch transactions for these items within date range
      let txQuery = supabase.from('stock_transactions').select('item_id, type, quantity');
      if (filters.dateFrom) txQuery = txQuery.gte('created_at', dayStartIso(filters.dateFrom));
      if (filters.dateTo) txQuery = txQuery.lte('created_at', dayEndIso(filters.dateTo));

      txQuery = txQuery.order('id');
      const txsByItem = new Map();
      for (const t of await fetchAllRows(txQuery)) {
        const key = Number(t.item_id);
        if (!txsByItem.has(key)) txsByItem.set(key, []);
        txsByItem.get(key).push(t);
      }

      return items.map(i => {
        const itemTxs = txsByItem.get(Number(i.id)) || [];
        const total_in = itemTxs.filter(t => t.type === 'IN').reduce((sum, t) => sum + (t.quantity || 0), 0);
        const total_out = itemTxs.filter(t => t.type === 'OUT').reduce((sum, t) => sum + (t.quantity || 0), 0);
        return {
          ...i,
          item_name: i.name,
          total_in,
          total_out
        };
      });
    }

    const { dateFrom, dateTo, search, styleName, orderNumber, purchaseNo } = filters;
    let joinConditions = 'i.id = st.item_id';
    let whereConditions = 'i.is_active = 1';
    let joinParams = [];
    let whereParams = [];

    if (dateFrom) { joinConditions += ' AND datetime(st.created_at) >= ?'; joinParams.push(dayStartSql(dateFrom)); }
    if (dateTo) { joinConditions += ' AND datetime(st.created_at) <= ?'; joinParams.push(dayEndSql(dateTo)); }

    if (search) {
      whereConditions += ' AND (i.name LIKE ? OR i.item_code LIKE ? OR i.style_name LIKE ? OR i.order_number LIKE ? OR i.purchase_no LIKE ?)';
      const s = `%${search}%`;
      whereParams.push(s, s, s, s, s);
    }

    if (styleName) { whereConditions += ' AND i.style_name = ?'; whereParams.push(styleName); }
    if (orderNumber) { whereConditions += ' AND i.order_number = ?'; whereParams.push(orderNumber); }
    if (purchaseNo) { whereConditions += ' AND i.purchase_no = ?'; whereParams.push(purchaseNo); }
    if (filters.buyerName) { whereConditions += ' AND i.buyer_name = ?'; whereParams.push(filters.buyerName); }
    if (filters.categoryId) { whereConditions += ' AND i.category_id = ?'; whereParams.push(filters.categoryId); }

    const params = [...joinParams, ...whereParams];
    const rows = dbPrepare(`SELECT i.id, i.item_code, i.notes, i.name as item_name, i.unit, i.unit_price, i.currency, i.style_name, i.purchase_no, i.order_number, i.order_quantity, i.size, i.color, i.buyer_name, COALESCE(SUM(CASE WHEN st.type = 'IN' THEN st.quantity ELSE 0 END), 0) as total_in, COALESCE(SUM(CASE WHEN st.type = 'OUT' THEN st.quantity ELSE 0 END), 0) as total_out, i.current_stock FROM items i LEFT JOIN stock_transactions st ON ${joinConditions} WHERE ${whereConditions} GROUP BY i.id ORDER BY i.name`).all(...params);
    return rows.filter(r => matchesScope(isSubcontractItem(r), filters));
  },

  async getDailySummary(date, filters = {}) {
    if (isCloudEnabled()) {
      const start = dayStartIso(date);
      const end = dayEndIso(date);
      const data = await fetchAllRows(getSupabase()
        .from('stock_transactions')
        .select('id, type, quantity, items(item_code, notes)')
        .gte('created_at', start)
        .lte('created_at', end));
      const scoped = (data || []).filter(t => matchesScope(isSubcontractItem(t.items), filters));

      return {
        in_transactions: scoped.filter(t => t.type === 'IN').length,
        out_transactions: scoped.filter(t => t.type === 'OUT').length,
        total_in_qty: scoped.filter(t => t.type === 'IN').reduce((sum, t) => sum + t.quantity, 0),
        total_out_qty: scoped.filter(t => t.type === 'OUT').reduce((sum, t) => sum + t.quantity, 0)
      };
    }
    const rows = dbPrepare(`SELECT st.id, st.type, st.quantity, i.item_code, i.notes FROM stock_transactions st JOIN items i ON st.item_id = i.id WHERE datetime(st.created_at) >= ? AND datetime(st.created_at) <= ?`).all(dayStartSql(date), dayEndSql(date))
      .filter(t => matchesScope(isSubcontractItem(t), filters));
    return {
      in_transactions: rows.filter(t => t.type === 'IN').length,
      out_transactions: rows.filter(t => t.type === 'OUT').length,
      total_in_qty: rows.filter(t => t.type === 'IN').reduce((sum, t) => sum + (t.quantity || 0), 0),
      total_out_qty: rows.filter(t => t.type === 'OUT').reduce((sum, t) => sum + (t.quantity || 0), 0),
    };
  },

  async getFieldSuggestions(field, query = '') {
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase()
        .from('stock_transactions')
        .select(field)
        .ilike(field, `%${query}%`)
        .not(field, 'is', null)
        .neq(field, '')
        .limit(20);
      if (error) throw error;
      return [...new Set(data.map(r => r[field]))].sort();
    }
    const validFields = { 'reference': 'reference', 'notes': 'notes' };
    const dbField = validFields[field];
    if (!dbField) return [];
    const q = `%${query}%`;
    return dbPrepare(`SELECT DISTINCT ${dbField} as value FROM stock_transactions WHERE ${dbField} LIKE ? AND ${dbField} IS NOT NULL AND TRIM(${dbField}) != '' ORDER BY ${dbField} ASC LIMIT 20`).all(q).map(r => r.value);
  },
};

module.exports = StockTransactionsRepo;
