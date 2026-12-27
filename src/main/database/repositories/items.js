const { dbPrepare, getSupabase, isCloudEnabled } = require('../connection');
const { normalizeBuyerName } = require('../../utils/buyer-normalizer');
const ItemPriceTiersRepo = require('./item-price-tiers');
const {
  normalizeItemSubcontract,
  encodeSubcontractItemNotes,
  extractSubcontractItemMeta,
  isSubcontractItem,
  matchesScope,
  stripSubcontractTags,
} = require('../../../shared/subcontract-utils');

const { fetchAllRows: fetchAll, orValue, escapeLike } = require('../../utils/cloud-fetch');

const SEARCH_COLUMNS = ['name', 'item_code', 'color', 'size', 'buyer_name', 'style_name', 'purchase_no', 'order_number'];
function searchClause(text) {
  const value = orValue(`%${text}%`);
  return SEARCH_COLUMNS.map(col => `${col}.ilike.${value}`).join(',');
}

const ItemsRepo = {
  async getAll(filters = {}) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      let query = supabase
        .from('items')
        .select('*, categories(name), suppliers(name)')
        .eq('is_active', true);

      if (filters.categoryId) query = query.eq('category_id', filters.categoryId);
      if (filters.supplierId) query = query.eq('supplier_id', filters.supplierId);
      if (filters.styleName) query = query.eq('style_name', filters.styleName);
      if (filters.orderNumber) query = query.eq('order_number', filters.orderNumber);
      if (filters.purchaseNo) query = query.eq('purchase_no', filters.purchaseNo);
      if (filters.buyerName) query = query.eq('buyer_name', filters.buyerName);
      // Enhanced search: if search term matches any issue_id, include the corresponding item IDs
      let matchingItemIdsFromSearch = [];
      if (filters.search) {
        try {
          const { data: matchedIssues } = await supabase
            .from('issues')
            .select('id, issue_id, produced_item_id, remarks')
            .ilike('issue_id', `%${filters.search}%`);
          if (matchedIssues && matchedIssues.length > 0) {
            const matchedIdsSet = new Set();
            matchedIssues.forEach(iss => {
              if (iss.produced_item_id) matchedIdsSet.add(Number(iss.produced_item_id));
              if (iss.remarks) {
                const m = String(iss.remarks).match(/\[PRODUCED_ITEM_IDS:([0-9,\s]+)\]/);
                if (m && m[1]) m[1].split(',').map(s => Number(s.trim())).filter(Boolean).forEach(id => matchedIdsSet.add(id));
              }
            });
            const issueDbIds = matchedIssues.map(i => i.id);
            const { data: matchedIssueItems } = await supabase
              .from('issue_items')
              .select('item_id')
              .in('issue_id', issueDbIds);
            (matchedIssueItems || []).forEach(ii => {
              if (ii.item_id) matchedIdsSet.add(Number(ii.item_id));
            });
            matchingItemIdsFromSearch = [...matchedIdsSet];
          }
        } catch (e) {
          console.warn('[ItemsRepo] Issue search lookup error:', e.message);
        }

        let orClause = searchClause(filters.search);
        if (matchingItemIdsFromSearch.length > 0) {
          orClause += `,id.in.(${matchingItemIdsFromSearch.join(',')})`;
        }
        query = query.or(orClause);
      }

      let data = await fetchAll(query.order('name', { ascending: true }));
      // Comparing two columns is not possible in the query itself
      if (filters.lowStock) data = data.filter(i => Number(i.current_stock) <= Number(i.min_stock_level));

      // Fire all supplementary queries in parallel instead of sequentially
      const [tiersMap, issueItemsData, targetIssuesData] = await Promise.all([
        ItemPriceTiersRepo.getAllActiveGrouped().catch(err => {
          console.warn('[ItemsRepo] Error fetching price tiers:', err.message);
          return {};
        }),
        fetchAll(
          getSupabase()
            .from('issue_items')
            .select('item_id, issues!inner(issue_id)')
        ).catch(err => {
          console.warn('[ItemsRepo] Error fetching issue items:', err.message);
          return [];
        }),
        fetchAll(
          getSupabase()
            .from('issues')
            .select('issue_id, produced_item_id, remarks')
        ).catch(err => {
          console.warn('[ItemsRepo] Error fetching target issues:', err.message);
          return [];
        })
      ]);

      const issueMap = {};
      if (Array.isArray(issueItemsData)) {
        issueItemsData.forEach(ii => {
          const issueNum = ii.issues?.issue_id;
          if (issueNum && ii.item_id) {
            if (!issueMap[ii.item_id]) issueMap[ii.item_id] = new Set();
            issueMap[ii.item_id].add(issueNum);
          }
        });
      }

      if (Array.isArray(targetIssuesData)) {
        targetIssuesData.forEach(iss => {
          if (!iss.issue_id) return;
          const prodIds = new Set();
          if (iss.produced_item_id) {
            prodIds.add(Number(iss.produced_item_id));
          }
          if (iss.remarks) {
            const match = String(iss.remarks).match(/\[PRODUCED_ITEM_IDS:([0-9,\s]+)\]/);
            if (match && match[1]) {
              match[1].split(',').map(s => Number(s.trim())).filter(Boolean).forEach(id => prodIds.add(id));
            }
          }
          
          prodIds.forEach(id => {
            if (!issueMap[id]) issueMap[id] = new Set();
            issueMap[id].add(iss.issue_id);
          });
        });
      }

      // Map Supabase relation format to match local format
      let mapped = data.map(i => {
        const itemTiers = tiersMap[i.id] || [];
        const itemIssues = issueMap[i.id];
        return normalizeItemSubcontract({
          ...i,
          category_name: i.categories?.name,
          supplier_name: i.suppliers?.name,
          issue_numbers: itemIssues && itemIssues.size > 0 
            ? [...itemIssues].sort((a, b) => a.localeCompare(undefined, { numeric: true, sensitivity: 'base' })).join(', ') 
            : null,
          price_tiers: itemTiers.length > 0 ? itemTiers : (Number(i.current_stock) > 0 ? [{ quantity: i.current_stock, unit_price: i.unit_price, currency: i.currency, conversion_rate: i.conversion_rate }] : [])
        });
      }).filter(i => matchesScope(i.is_subcontract, filters));
      if (filters.subcontractRole) {
        const wantRole = String(filters.subcontractRole).toUpperCase();
        mapped = mapped.filter(i => i.subcontract_role === wantRole);
      }
      return mapped;
    }

    // Local Fallback
    let where = ['i.is_active = 1'];
    let params = [];
    if (filters.categoryId) { where.push('i.category_id = ?'); params.push(filters.categoryId); }
    if (filters.supplierId) { where.push('i.supplier_id = ?'); params.push(filters.supplierId); }
    if (filters.styleName) { where.push('i.style_name = ?'); params.push(filters.styleName); }
    if (filters.orderNumber) { where.push('i.order_number = ?'); params.push(filters.orderNumber); }
    if (filters.purchaseNo) { where.push('i.purchase_no = ?'); params.push(filters.purchaseNo); }
    if (filters.buyerName) { where.push('i.buyer_name = ?'); params.push(filters.buyerName); }
    if (filters.search) {
      where.push('(i.name LIKE ? OR i.item_code LIKE ? OR i.color LIKE ? OR i.size LIKE ? OR i.buyer_name LIKE ? OR i.style_name LIKE ? OR i.purchase_no LIKE ? OR i.order_number LIKE ? OR i.id IN (SELECT ii.item_id FROM issue_items ii JOIN issues iss ON ii.issue_id = iss.id WHERE iss.issue_id LIKE ?) OR i.id IN (SELECT iss.produced_item_id FROM issues iss WHERE iss.issue_id LIKE ? AND iss.produced_item_id IS NOT NULL))');
      const s = `%${filters.search}%`; params.push(s, s, s, s, s, s, s, s, s, s);
    }
    if (filters.lowStock) { where.push('i.current_stock <= i.min_stock_level'); }
    const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = dbPrepare(`
      SELECT i.*, c.name as category_name, s.name as supplier_name,
        (SELECT GROUP_CONCAT(DISTINCT iss.issue_id) 
         FROM issue_items ii 
         JOIN issues iss ON ii.issue_id = iss.id 
         WHERE ii.item_id = i.id
        ) as raw_issue_numbers
      FROM items i 
      LEFT JOIN categories c ON i.category_id = c.id 
      LEFT JOIN suppliers s ON i.supplier_id = s.id 
      ${w} 
      ORDER BY i.name ASC
    `).all(...params);
    
    let allIssues = [];
    try {
      allIssues = dbPrepare(`SELECT issue_id, produced_item_id, produced_item_ids, remarks FROM issues WHERE (produced_item_id IS NOT NULL OR produced_item_ids IS NOT NULL OR remarks LIKE '%[PRODUCED_ITEM_IDS:%')`).all();
    } catch (e) {
      allIssues = dbPrepare(`SELECT issue_id, produced_item_id, remarks FROM issues WHERE (produced_item_id IS NOT NULL OR remarks LIKE '%[PRODUCED_ITEM_IDS:%')`).all();
    }
    const issueMap = {};
    allIssues.forEach(iss => {
      if (!iss.issue_id) return;
      const prodIds = new Set();
      if (iss.produced_item_ids) {
        try {
          const parsed = typeof iss.produced_item_ids === 'string' ? JSON.parse(iss.produced_item_ids) : iss.produced_item_ids;
          if (Array.isArray(parsed)) parsed.map(Number).filter(Boolean).forEach(id => prodIds.add(id));
        } catch(e){}
      }
      if (iss.remarks) {
        const match = String(iss.remarks).match(/\[PRODUCED_ITEM_IDS:([0-9,\s]+)\]/);
        if (match && match[1]) {
          match[1].split(',').map(s => Number(s.trim())).filter(Boolean).forEach(id => prodIds.add(id));
        }
      }
      if (iss.produced_item_id) {
        prodIds.add(Number(iss.produced_item_id));
      }
      prodIds.forEach(id => {
        if (!issueMap[id]) issueMap[id] = new Set();
        issueMap[id].add(iss.issue_id);
      });
    });

    const tiersMap = await ItemPriceTiersRepo.getAllActiveGrouped();
    return rows.map(i => {
      const itemTiers = tiersMap[i.id] || [];
      const set = new Set();
      if (i.raw_issue_numbers) {
        i.raw_issue_numbers.split(',').forEach(n => {
          if (n && n.trim()) set.add(n.trim());
        });
      }
      if (issueMap[i.id]) {
        issueMap[i.id].forEach(n => {
          if (n && n.trim()) set.add(n.trim());
        });
      }
      return normalizeItemSubcontract({
        ...i,
        issue_numbers: set.size > 0 
          ? [...set].sort((a, b) => a.localeCompare(undefined, { numeric: true, sensitivity: 'base' })).join(', ') 
          : null,
        price_tiers: itemTiers.length > 0 ? itemTiers : (Number(i.current_stock) > 0 ? [{ quantity: i.current_stock, unit_price: i.unit_price, currency: i.currency, conversion_rate: i.conversion_rate }] : [])
      });
    }).filter(i => matchesScope(i.is_subcontract, filters) && (!filters.subcontractRole || i.subcontract_role === String(filters.subcontractRole).toUpperCase()));
  },

  async getById(id) {
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase()
        .from('items')
        .select('*, categories(name), suppliers(name)')
        .eq('id', id)
        .single();
      if (error) throw error;
      const tiers = await ItemPriceTiersRepo.getActiveByItem(id);
      return normalizeItemSubcontract({
        ...data,
        category_name: data.categories?.name,
        supplier_name: data.suppliers?.name,
        price_tiers: tiers.length > 0 ? tiers : (Number(data.current_stock) > 0 ? [{ quantity: data.current_stock, unit_price: data.unit_price, currency: data.currency, conversion_rate: data.conversion_rate }] : [])
      });
    }
    const item = dbPrepare(`SELECT i.*, c.name as category_name, s.name as supplier_name FROM items i LEFT JOIN categories c ON i.category_id = c.id LEFT JOIN suppliers s ON i.supplier_id = s.id WHERE i.id = ?`).get(id);
    if (!item) return null;
    const tiers = await ItemPriceTiersRepo.getActiveByItem(id);
    return normalizeItemSubcontract({
      ...item,
      price_tiers: tiers.length > 0 ? tiers : (Number(item.current_stock) > 0 ? [{ quantity: item.current_stock, unit_price: item.unit_price, currency: item.currency, conversion_rate: item.conversion_rate }] : [])
    });
  },

  async search(query, filters = {}) {
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase()
        .from('items')
        .select('*, categories(name)')
        .eq('is_active', true)
        .or(searchClause(query))
        .limit(50)
        .order('name', { ascending: true })
        .order('id', { ascending: true });
      if (error) throw error;
      const tiersMap = await ItemPriceTiersRepo.getAllActiveGrouped();
      return data.map(i => {
        const itemTiers = tiersMap[i.id] || [];
        return normalizeItemSubcontract({
          ...i,
          category_name: i.categories?.name,
          price_tiers: itemTiers.length > 0 ? itemTiers : (Number(i.current_stock) > 0 ? [{ quantity: i.current_stock, unit_price: i.unit_price, currency: i.currency, conversion_rate: i.conversion_rate }] : [])
        });
      }).filter(i => matchesScope(i.is_subcontract, filters));
    }
    const s = `%${query}%`;
    const rows = dbPrepare(`SELECT i.*, c.name as category_name FROM items i LEFT JOIN categories c ON i.category_id = c.id WHERE i.is_active = 1 AND (i.name LIKE ? OR i.item_code LIKE ? OR i.color LIKE ? OR i.size LIKE ? OR i.buyer_name LIKE ? OR i.style_name LIKE ? OR i.purchase_no LIKE ? OR i.order_number LIKE ?) ORDER BY i.name ASC LIMIT 50`).all(s, s, s, s, s, s, s, s);
    const tiersMap = await ItemPriceTiersRepo.getAllActiveGrouped();
    return rows.map(i => {
      const itemTiers = tiersMap[i.id] || [];
      return normalizeItemSubcontract({
        ...i,
        price_tiers: itemTiers.length > 0 ? itemTiers : (Number(i.current_stock) > 0 ? [{ quantity: i.current_stock, unit_price: i.unit_price, currency: i.currency, conversion_rate: i.conversion_rate }] : [])
      });
    }).filter(i => matchesScope(i.is_subcontract, filters));
  },

  async create(data) {
    const isSub = Boolean(data.isSubcontract || data.is_subcontract || /^SC-\d+/i.test(data.itemCode || ''));
    const finalCode = data.itemCode || await this.getNextCode(null, { subcontract: isSub });
    // Normalize buyer name to canonical format
    const normalizedBuyer = data.buyerName ? normalizeBuyerName(data.buyerName) : null;
    const conversionRate = data.currency === 'USD' ? (Number(data.conversionRate) || null) : null;
    const encodedNotes = encodeSubcontractItemNotes(data.notes, {
      isSubcontract: isSub,
      subcontractRole: data.subcontractRole || data.subcontract_role,
      subcontractClient: data.subcontractClient || data.subcontract_client,
      subcontractRef: data.subcontractRef || data.subcontract_ref,
      sourceType: data.sourceType,
    });
    
    if (isCloudEnabled()) {
      const { data: inserted, error } = await getSupabase()
        .from('items')
        .insert([{
          item_code: finalCode,
          name: data.name,
          category_id: data.categoryId || null,
          size: data.size || null,
          color: data.color || null,
          unit: data.unit || 'pcs',
          supplier_id: data.supplierId || null,
          opening_stock: data.openingStock || 0,
          current_stock: data.openingStock || 0,
          min_stock_level: data.minStockLevel || 0,
          notes: encodedNotes || null,
          buyer_name: normalizedBuyer,
          style_name: data.styleName || null,
          purchase_no: data.purchaseNo || null,
          order_number: data.orderNumber || null,
          order_quantity: data.orderQuantity || 0,
          unit_price: data.unitPrice || 0,
          currency: data.currency || 'BDT',
          conversion_rate: conversionRate,
          source_type: data.sourceType || 'SOURCE'
        }])
        .select()
        .single();
      if (error) throw error;
      if (data.openingStock && Number(data.openingStock) > 0) {
        try {
          await ItemPriceTiersRepo.addStockTier(inserted.id, data.openingStock, data.unitPrice, data.currency, conversionRate);
        } catch (e) {
          console.error('[ItemsRepo] Failed to create opening stock tier:', e.message);
        }
      }
      return inserted.id;
    }

    const insertedId = dbPrepare(`INSERT INTO items (item_code, name, category_id, size, color, unit, supplier_id, opening_stock, current_stock, min_stock_level, notes, buyer_name, style_name, purchase_no, order_number, order_quantity, unit_price, currency, conversion_rate, source_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      finalCode, data.name, data.categoryId||null, data.size||null, data.color||null, data.unit||'pcs', data.supplierId||null, data.openingStock||0, data.openingStock||0, data.minStockLevel||0, encodedNotes||null, normalizedBuyer, data.styleName||null, data.purchaseNo||null, data.orderNumber||null, data.orderQuantity||0, data.unitPrice||0, data.currency||'BDT', conversionRate, data.sourceType||'SOURCE'
    ).lastInsertRowid;

    if (data.openingStock && Number(data.openingStock) > 0) {
      try {
        await ItemPriceTiersRepo.addStockTier(insertedId, data.openingStock, data.unitPrice, data.currency, conversionRate);
      } catch (e) {
        console.error('[ItemsRepo] Failed to create local opening stock tier:', e.message);
      }
    }
    return insertedId;
  },

  async update(id, data) {
    // Normalize buyer name to canonical format
    const normalizedBuyer = data.buyerName ? normalizeBuyerName(data.buyerName) : null;
    const conversionRate = data.currency === 'USD' ? (Number(data.conversionRate) || null) : null;

    let existingMeta = { isSubcontract: false, subcontractRole: null, subcontractClient: '', subcontractRef: '' };
    try {
      const existing = await this.getById(id);
      if (existing) existingMeta = extractSubcontractItemMeta(existing);
    } catch (e) {}

    const isSub = data.isSubcontract !== undefined || data.is_subcontract !== undefined
      ? Boolean(data.isSubcontract || data.is_subcontract)
      : existingMeta.isSubcontract;
    const encodedNotes = encodeSubcontractItemNotes(data.notes, {
      isSubcontract: isSub,
      subcontractRole: data.subcontractRole || data.subcontract_role || existingMeta.subcontractRole,
      subcontractClient: data.subcontractClient !== undefined
        ? data.subcontractClient
        : (data.subcontract_client !== undefined ? data.subcontract_client : existingMeta.subcontractClient),
      subcontractRef: data.subcontractRef !== undefined
        ? data.subcontractRef
        : (data.subcontract_ref !== undefined ? data.subcontract_ref : existingMeta.subcontractRef),
      sourceType: data.sourceType,
    });
    
    if (isCloudEnabled()) {
      const { error } = await getSupabase()
        .from('items')
        .update({
          name: data.name,
          category_id: data.categoryId || null,
          size: data.size || null,
          color: data.color || null,
          unit: data.unit || 'pcs',
          supplier_id: data.supplierId || null,
          min_stock_level: data.minStockLevel || 0,
          notes: encodedNotes || null,
          buyer_name: normalizedBuyer,
          style_name: data.styleName || null,
          purchase_no: data.purchaseNo || null,
          order_number: data.orderNumber || null,
          order_quantity: data.orderQuantity || 0,
          unit_price: data.unitPrice || 0,
          currency: data.currency || 'BDT',
          conversion_rate: conversionRate,
          source_type: data.sourceType || 'SOURCE',
          updated_at: new Date().toISOString()
        })
        .eq('id', id);
      if (error) throw error;
      return true;
    }
    return dbPrepare(`UPDATE items SET name=?, category_id=?, size=?, color=?, unit=?, supplier_id=?, min_stock_level=?, notes=?, buyer_name=?, style_name=?, purchase_no=?, order_number=?, order_quantity=?, unit_price=?, currency=?, conversion_rate=?, source_type=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(
      data.name, data.categoryId||null, data.size||null, data.color||null, data.unit||'pcs', data.supplierId||null, data.minStockLevel||0, encodedNotes||null, normalizedBuyer, data.styleName||null, data.purchaseNo||null, data.orderNumber||null, data.orderQuantity||0, data.unitPrice||0, data.currency||'BDT', conversionRate, data.sourceType||'SOURCE', id
    );
  },

  async updateStock(id, newStock) {
    if (isCloudEnabled()) {
      const { error } = await getSupabase()
        .from('items')
        .update({ current_stock: newStock, updated_at: new Date().toISOString() })
        .eq('id', id);
      if (error) throw error;
      return true;
    }
    return dbPrepare(`UPDATE items SET current_stock = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(newStock, id);
  },

  async updateConversionRate(id, conversionRate) {
    if (isCloudEnabled()) {
      const { error } = await getSupabase()
        .from('items')
        .update({ conversion_rate: conversionRate, updated_at: new Date().toISOString() })
        .eq('id', id);
      if (error) throw error;
      return true;
    }
    return dbPrepare(`UPDATE items SET conversion_rate = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(conversionRate, id);
  },

  /**
   * Add `delta` to current_stock and return { stockBefore, stockAfter }.
   * In the cloud the update only goes through if the stock is still the value we read, and is
   * tried again otherwise, so two PCs changing the same item cannot overwrite each other.
   */
  async changeStock(id, delta, { clampToZero = false } = {}) {
    const next = (before, name) => {
      const after = Math.round((before + Number(delta)) * 1e6) / 1e6;
      if (after >= 0 || delta >= 0) return after;
      if (clampToZero) return 0;
      throw new Error(`Insufficient stock for "${name}". Available: ${before}, Requested: ${-delta}`);
    };

    if (!isCloudEnabled()) {
      const row = dbPrepare('SELECT name, current_stock FROM items WHERE id = ?').get(id);
      if (!row) throw new Error(`Item not found: ${id}`);
      const stockBefore = Number(row.current_stock) || 0;
      const stockAfter = next(stockBefore, row.name);
      dbPrepare('UPDATE items SET current_stock = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(stockAfter, id);
      return { stockBefore, stockAfter };
    }

    const supabase = getSupabase();
    for (let attempt = 0; attempt < 12; attempt++) {
      const { data: row, error } = await supabase.from('items').select('name, current_stock').eq('id', id).maybeSingle();
      if (error) throw error;
      if (!row) throw new Error(`Item not found: ${id}`);
      const stockBefore = Number(row.current_stock) || 0;
      const stockAfter = next(stockBefore, row.name);
      let update = supabase.from('items')
        .update({ current_stock: stockAfter, updated_at: new Date().toISOString() })
        .eq('id', id);
      update = row.current_stock === null ? update.is('current_stock', null) : update.eq('current_stock', row.current_stock);
      const { data: changed, error: updateErr } = await update.select('id');
      if (updateErr) throw updateErr;
      if (changed && changed.length > 0) return { stockBefore, stockAfter };
      await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 80 * (attempt + 1)));
    }
    throw new Error('This item is being changed on another PC right now. Please try again.');
  },


  async delete(id) {
    if (isCloudEnabled()) {
      const { error } = await getSupabase()
        .from('items')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('id', id);
      if (error) throw error;
      return true;
    }
    return dbPrepare(`UPDATE items SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(id);
  },

  async getCount(filters = {}) {
    if (isCloudEnabled()) {
      const data = await fetchAll(
        getSupabase()
          .from('items')
          .select('id, item_code, notes')
          .eq('is_active', true)
      );
      return (data || []).filter(i => matchesScope(isSubcontractItem(i), filters)).length;
    }
    const rows = dbPrepare('SELECT id, item_code, notes FROM items WHERE is_active = 1').all();
    return rows.filter(i => matchesScope(isSubcontractItem(i), filters)).length;
  },

  async getTotalStock(filters = {}) {
    if (isCloudEnabled()) {
      const data = await fetchAll(
        getSupabase()
          .from('items')
          .select('item_code, notes, current_stock')
          .eq('is_active', true)
      );
      return (data || [])
        .filter(i => matchesScope(isSubcontractItem(i), filters))
        .reduce((sum, item) => sum + (item.current_stock || 0), 0);
    }
    const rows = dbPrepare('SELECT item_code, notes, current_stock FROM items WHERE is_active = 1').all();
    return rows
      .filter(i => matchesScope(isSubcontractItem(i), filters))
      .reduce((sum, item) => sum + (item.current_stock || 0), 0);
  },

  async getTotalValue(filters = {}) {
    if (isCloudEnabled()) {
      try {
        const tiers = await fetchAll(getSupabase()
          .from('item_price_tiers')
          .select('quantity, unit_price, currency, conversion_rate, items(item_code, notes, is_active)')
          .gt('quantity', 0));
        const scopedTiers = tiers.filter(t => t.items?.is_active !== false && matchesScope(isSubcontractItem(t.items), filters));
        if (scopedTiers.length > 0) {
          const res = { BDT: 0, USD: 0 };
          scopedTiers.forEach(t => {
            const qty = Number(t.quantity) || 0;
            const price = Number(t.unit_price) || 0;
            const val = qty * price;
            if (t.currency === 'USD') {
              res.USD += val;
              res.BDT += val * (Number(t.conversion_rate) || 1);
            } else {
              res.BDT += val;
            }
          });
          return res;
        }
      } catch (e) {
        console.warn('[ItemsRepo] Price tiers not readable, using item prices:', e.message);
      }

      const data = await fetchAll(
        getSupabase()
          .from('items')
          .select('item_code, notes, current_stock, unit_price, currency, conversion_rate')
          .eq('is_active', true)
      );
      const res = { BDT: 0, USD: 0 };
      (data || [])
        .filter(i => matchesScope(isSubcontractItem(i), filters))
        .forEach(i => {
          const stock = Number(i.current_stock) || 0;
          const price = Number(i.unit_price) || 0;
          const val = stock * price;
          if (i.currency === 'USD') {
            res.USD += val;
            res.BDT += val * (Number(i.conversion_rate) || 1);
          } else {
            res.BDT += val;
          }
        });
      return res;
    }

    try {
      const tierRows = dbPrepare(`
        SELECT t.quantity, t.unit_price, t.currency, t.conversion_rate, i.item_code, i.notes
        FROM item_price_tiers t
        JOIN items i ON t.item_id = i.id
        WHERE i.is_active = 1 AND t.quantity > 0
      `).all().filter(r => matchesScope(isSubcontractItem({ item_code: r.item_code, notes: r.notes }), filters));
      if (tierRows.length > 0) {
        const res = { BDT: 0, USD: 0 };
        tierRows.forEach(t => {
          const val = (Number(t.quantity) || 0) * (Number(t.unit_price) || 0);
          if (t.currency === 'USD') {
            res.USD += val;
            res.BDT += val * (Number(t.conversion_rate) || 1);
          } else {
            res.BDT += val;
          }
        });
        return res;
      }
    } catch (e) {}

    const rows = dbPrepare(`
      SELECT item_code, notes, current_stock, unit_price, currency, conversion_rate
      FROM items WHERE is_active = 1
    `).all().filter(i => matchesScope(isSubcontractItem(i), filters));
    const res = { BDT: 0, USD: 0 };
    rows.forEach(i => {
      const val = (Number(i.current_stock) || 0) * (Number(i.unit_price) || 0);
      if (i.currency === 'USD') {
        res.USD += val;
        res.BDT += val * (Number(i.conversion_rate) || 1);
      } else {
        res.BDT += val;
      }
    });
    return res;
  },

  async getLowStockCount(filters = {}) {
    if (isCloudEnabled()) {
      const data = await fetchAll(
        getSupabase()
          .from('items')
          .select('item_code, notes, current_stock, min_stock_level')
          .eq('is_active', true)
      );
      return (data || [])
        .filter(i => matchesScope(isSubcontractItem(i), filters))
        .filter(i => i.current_stock <= i.min_stock_level && i.min_stock_level > 0).length;
    }
    const rows = dbPrepare('SELECT item_code, notes, current_stock, min_stock_level FROM items WHERE is_active = 1 AND current_stock <= min_stock_level AND min_stock_level > 0').all();
    return rows.filter(i => matchesScope(isSubcontractItem(i), filters)).length;
  },

  async getLowStockItems(filters = {}) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      let query = supabase
        .from('items')
        .select('*, categories(name)')
        .eq('is_active', true);
      
      if (filters.categoryId) query = query.eq('category_id', filters.categoryId);
      if (filters.supplierId) query = query.eq('supplier_id', filters.supplierId);
      if (filters.buyerName) query = query.eq('buyer_name', filters.buyerName);
      if (filters.styleName) query = query.eq('style_name', filters.styleName);
      if (filters.orderNumber) query = query.eq('order_number', filters.orderNumber);
      if (filters.purchaseNo) query = query.eq('purchase_no', filters.purchaseNo);
      if (filters.search) query = query.or(searchClause(filters.search));

      const data = await fetchAll(query);
      return (data || [])
        .filter(i => matchesScope(isSubcontractItem(i), filters))
        .filter(i => i.current_stock <= i.min_stock_level && i.min_stock_level > 0)
        .map(i => ({ ...i, category_name: i.categories?.name }))
        .sort((a, b) => (a.current_stock - a.min_stock_level) - (b.current_stock - b.min_stock_level));
    }

    let where = ['i.is_active = 1', 'i.current_stock <= i.min_stock_level', 'i.min_stock_level > 0'];
    let params = [];
    if (filters.categoryId) { where.push('i.category_id = ?'); params.push(filters.categoryId); }
    if (filters.supplierId) { where.push('i.supplier_id = ?'); params.push(filters.supplierId); }
    if (filters.buyerName) { where.push('i.buyer_name = ?'); params.push(filters.buyerName); }
    if (filters.styleName) { where.push('i.style_name = ?'); params.push(filters.styleName); }
    if (filters.orderNumber) { where.push('i.order_number = ?'); params.push(filters.orderNumber); }
    if (filters.purchaseNo) { where.push('i.purchase_no = ?'); params.push(filters.purchaseNo); }
    if (filters.search) {
      where.push(`(${SEARCH_COLUMNS.map(col => `i.${col} LIKE ?`).join(' OR ')})`);
      params.push(...SEARCH_COLUMNS.map(() => `%${filters.search}%`));
    }

    const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    return dbPrepare(`SELECT i.*, c.name as category_name FROM items i LEFT JOIN categories c ON i.category_id = c.id ${w} ORDER BY (i.current_stock - i.min_stock_level) ASC`).all(...params)
      .filter(i => matchesScope(isSubcontractItem(i), filters));
  },

  async findMatchingItem(criteria) {
    if (!criteria || !criteria.name) return null;
    const cleanName = criteria.name.trim();
    const cleanSize = criteria.size ? criteria.size.trim() : null;
    const cleanColor = criteria.color ? criteria.color.trim() : null;
    const cleanStyle = criteria.styleName ? criteria.styleName.trim() : null;
    const cleanOrder = criteria.orderNumber ? criteria.orderNumber.trim() : null;
    const cleanPO = criteria.purchaseNo ? criteria.purchaseNo.trim() : null;

    if (isCloudEnabled()) {
      let query = getSupabase()
        .from('items')
        .select('id, item_code, name, is_active')
        .eq('is_active', true)
        .ilike('name', escapeLike(cleanName));

      if (cleanSize) query = query.ilike('size', escapeLike(cleanSize));
      else query = query.or('size.is.null,size.eq.');

      if (cleanColor) query = query.ilike('color', escapeLike(cleanColor));
      else query = query.or('color.is.null,color.eq.');

      if (cleanStyle) query = query.ilike('style_name', escapeLike(cleanStyle));
      else query = query.or('style_name.is.null,style_name.eq.');

      if (cleanOrder) query = query.ilike('order_number', escapeLike(cleanOrder));
      else query = query.or('order_number.is.null,order_number.eq.');

      if (cleanPO) query = query.ilike('purchase_no', escapeLike(cleanPO));
      else query = query.or('purchase_no.is.null,purchase_no.eq.');

      const { data, error } = await query.limit(1);
      if (error || !data || data.length === 0) return null;
      return data[0];
    }

    let sql = 'SELECT id, item_code, name FROM items WHERE is_active = 1 AND LOWER(TRIM(name)) = LOWER(?)';
    const params = [cleanName];

    if (cleanSize) { sql += ' AND LOWER(TRIM(size)) = LOWER(?)'; params.push(cleanSize); }
    else { sql += " AND (size IS NULL OR TRIM(size) = '')"; }

    if (cleanColor) { sql += ' AND LOWER(TRIM(color)) = LOWER(?)'; params.push(cleanColor); }
    else { sql += " AND (color IS NULL OR TRIM(color) = '')"; }

    if (cleanStyle) { sql += ' AND LOWER(TRIM(style_name)) = LOWER(?)'; params.push(cleanStyle); }
    else { sql += " AND (style_name IS NULL OR TRIM(style_name) = '')"; }

    if (cleanOrder) { sql += ' AND LOWER(TRIM(order_number)) = LOWER(?)'; params.push(cleanOrder); }
    else { sql += " AND (order_number IS NULL OR TRIM(order_number) = '')"; }

    if (cleanPO) { sql += ' AND LOWER(TRIM(purchase_no)) = LOWER(?)'; params.push(cleanPO); }
    else { sql += " AND (purchase_no IS NULL OR TRIM(purchase_no) = '')"; }

    sql += ' LIMIT 1';
    return dbPrepare(sql).get(...params) || null;
  },

  async checkCodeExists(code, excludeId = null, options = {}) {
    let excludeApprovalId = null;
    let checkPending = true;
    if (typeof options === 'object' && options !== null) {
      excludeApprovalId = options.excludeApprovalId || null;
      if (options.checkPending !== undefined) checkPending = options.checkPending;
    } else if (typeof options === 'number' || typeof options === 'string') {
      excludeApprovalId = options;
    }

    if (isCloudEnabled()) {
      let query = getSupabase().from('items').select('id').eq('item_code', code);
      if (excludeId) query = query.neq('id', excludeId);
      const { data, error } = await query;
      if (error) throw error;
      if (data && data.length > 0) return data[0];

      if (!checkPending) return null;

      // Also check pending approvals
      let pQuery = getSupabase()
        .from('approvals')
        .select('id, data')
        .eq('type', 'CREATE_ITEM')
        .eq('status', 'PENDING');
      if (excludeApprovalId) {
        pQuery = pQuery.neq('id', excludeApprovalId);
      }
      const { data: pending, error: pErr } = await pQuery;
      
      if (pErr) throw pErr;
      const found = (pending || []).find(a => {
        const d = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
        return d && d.itemCode === code;
      });
      return found ? { id: 'pending' } : null;
    }

    if (excludeId) {
      const existing = dbPrepare('SELECT id FROM items WHERE item_code = ? AND id != ?').get(code, excludeId);
      if (existing) return existing;
    } else {
      const existing = dbPrepare('SELECT id FROM items WHERE item_code = ?').get(code);
      if (existing) return existing;
    }

    if (!checkPending) return null;

    // Check pending approvals locally
    let sql = "SELECT id, data FROM approvals WHERE type = 'CREATE_ITEM' AND status = 'PENDING'";
    const params = [];
    if (excludeApprovalId) {
      sql += " AND id != ?";
      params.push(excludeApprovalId);
    }
    const pending = dbPrepare(sql).all(...params);
    const found = pending.find(a => {
      const d = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
      return d && d.itemCode === code;
    });
    return found ? { id: 'pending' } : null;
  },

  async getDistinctValues(filters = {}) {
    if (isCloudEnabled()) {
      // Fetching all items across pages to avoid Supabase 1,000 row truncation limit
      const rawData = await fetchAll(
        getSupabase()
          .from('items')
          .select('item_code, name, color, size, style_name, purchase_no, order_number, buyer_name, notes')
          .eq('is_active', true)
      );
      const data = rawData.filter(i => matchesScope(isSubcontractItem(i), filters));

      // Efficient unique extraction
      const res = { names: new Set(), colors: new Set(), sizes: new Set(), styles: new Set(), purchases: new Set(), orders: new Set(), buyers: new Set(), notes: new Set() };
      
      data.forEach(i => {
        if (i.name) res.names.add(i.name);
        if (i.color) res.colors.add(i.color);
        if (i.size) res.sizes.add(i.size);
        if (i.style_name) res.styles.add(i.style_name);
        if (i.purchase_no) res.purchases.add(i.purchase_no);
        if (i.order_number) res.orders.add(i.order_number);
        if (i.buyer_name) res.buyers.add(i.buyer_name);
        const cleanNote = stripSubcontractTags(i.notes);
        if (cleanNote) res.notes.add(cleanNote);
      });

      const cData = await fetchAll(
        getSupabase()
          .from('challans')
          .select('receiver_name')
          .not('receiver_name', 'is', null)
          .neq('receiver_name', '')
      ).catch(() => []);
      const receivers = new Set();
      if (cData) cData.forEach(c => receivers.add(c.receiver_name));

      return {
        names: [...res.names].sort(),
        colors: [...res.colors].sort(),
        sizes: [...res.sizes].sort(),
        styles: [...res.styles].sort(),
        purchases: [...res.purchases].sort(),
        orders: [...res.orders].sort(),
        buyers: [...res.buyers].sort(),
        notes: [...res.notes].sort(),
        receivers: [...receivers].sort(),
      };
    }

    const allItems = dbPrepare("SELECT item_code, name, color, size, style_name, purchase_no, order_number, buyer_name, notes FROM items WHERE is_active = 1").all()
      .filter(i => matchesScope(isSubcontractItem(i), filters));
    const names = [...new Set(allItems.map(r => r.name).filter(Boolean))].sort();
    const colors = [...new Set(allItems.map(r => r.color).filter(Boolean))].sort();
    const sizes = [...new Set(allItems.map(r => r.size).filter(Boolean))].sort();
    const styles = [...new Set(allItems.map(r => r.style_name).filter(Boolean))].sort();
    const purchases = [...new Set(allItems.map(r => r.purchase_no).filter(Boolean))].sort();
    const orders = [...new Set(allItems.map(r => r.order_number).filter(Boolean))].sort();
    const buyers = [...new Set(allItems.map(r => r.buyer_name).filter(Boolean))].sort();
    const notes = [...new Set(allItems.map(r => stripSubcontractTags(r.notes)).filter(Boolean))].sort();
    const receivers = dbPrepare("SELECT DISTINCT receiver_name FROM challans WHERE receiver_name IS NOT NULL AND TRIM(receiver_name) != '' ORDER BY receiver_name").all().map(r => r.receiver_name);
    return { names, colors, sizes, styles, purchases, orders, buyers, notes, receivers };
  },

  async getNextCode(excludeApprovalId = null, options = {}) {
    let resolvedExcludeId = excludeApprovalId;
    let resolvedOptions = options || {};
    if (typeof excludeApprovalId === 'object' && excludeApprovalId !== null) {
      resolvedOptions = excludeApprovalId;
      resolvedExcludeId = excludeApprovalId.excludeApprovalId || null;
    }

    const isSub = Boolean(resolvedOptions.subcontract);
    const codePrefix = isSub ? 'SC' : 'KADAL';
    const codeRegex = isSub ? /^SC-(\d+)$/i : /KADAL-(\d+)/i;

    let maxSeq = 0;

    if (isCloudEnabled()) {
      const supabase = getSupabase();

      if (isSub) {
        const scItems = await fetchAll(
          supabase.from('items').select('item_code').ilike('item_code', 'SC-%')
        ).catch(() => []);
        (scItems || []).forEach(i => {
          const m = String(i.item_code || '').match(codeRegex);
          if (m) {
            const num = parseInt(m[1], 10);
            if (!isNaN(num) && num > maxSeq) maxSeq = num;
          }
        });
      } else {
        // 1. Check most recent items by auto-incrementing id (newest items always have highest id)
        const { data: recentById } = await supabase
          .from('items')
          .select('item_code')
          .order('id', { ascending: false })
          .limit(50);

        (recentById || []).forEach(i => {
          if (!i.item_code) return;
          const m = i.item_code.match(codeRegex);
          if (m) {
            const num = parseInt(m[1], 10);
            if (num > maxSeq) maxSeq = num;
          }
        });

        // 2. Unlimited multi-magnitude check: scan dynamically from higher digit lengths downward
        const currentDigits = maxSeq > 0 ? String(maxSeq).length : 4;
        const maxDigitsToCheck = Math.max(currentDigits + 2, 8);

        for (let digits = maxDigitsToCheck; digits >= Math.max(currentDigits, 4); digits--) {
          const pattern = 'KADAL-' + '_'.repeat(digits);
          const { data } = await supabase
            .from('items')
            .select('item_code')
            .like('item_code', pattern)
            .order('item_code', { ascending: false })
            .limit(1);

          if (data && data.length > 0) {
            const m = data[0].item_code.match(codeRegex);
            if (m) {
              const num = parseInt(m[1], 10);
              if (num > maxSeq) maxSeq = num;
            }
            break; // Found the highest digit group
          }
        }
      }

      // Also fetch pending approvals to ensure reserved codes are skipped
      let pQuery = supabase
        .from('approvals')
        .select('id, data')
        .eq('type', 'CREATE_ITEM')
        .eq('status', 'PENDING');
      if (resolvedExcludeId) {
        pQuery = pQuery.neq('id', resolvedExcludeId);
      }
      const { data: pending } = await pQuery;
      
      if (pending) {
        pending.forEach(a => {
          const d = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
          if (d && d.itemCode) {
            const m = d.itemCode.match(codeRegex);
            if (m) {
              const num = parseInt(m[1], 10);
              if (num > maxSeq) maxSeq = num;
            }
          }
        });
      }
    } else {
      if (isSub) {
        const rows = dbPrepare("SELECT item_code FROM items WHERE item_code LIKE 'SC-%'").all();
        rows.forEach(r => {
          const m = String(r.item_code || '').match(codeRegex);
          if (m) {
            const num = parseInt(m[1], 10);
            if (!isNaN(num) && num > maxSeq) maxSeq = num;
          }
        });
      } else {
        const row = dbPrepare(`
          SELECT MAX(CAST(SUBSTR(item_code, 7) AS INTEGER)) AS max_seq
          FROM items
          WHERE item_code LIKE 'KADAL-%'
            AND SUBSTR(item_code, 7) GLOB '[0-9]*'
        `).get();
        if (row && row.max_seq && row.max_seq > maxSeq) {
          maxSeq = row.max_seq;
        }
      }

      // Check pending approvals locally
      let sql = "SELECT id, data FROM approvals WHERE type = 'CREATE_ITEM' AND status = 'PENDING'";
      const params = [];
      if (resolvedExcludeId) {
        sql += " AND id != ?";
        params.push(resolvedExcludeId);
      }
      const pending = dbPrepare(sql).all(...params);
      pending.forEach(a => {
        const d = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
        if (d && d.itemCode) {
          const m = d.itemCode.match(codeRegex);
          if (m) {
            const num = parseInt(m[1], 10);
            if (num > maxSeq) maxSeq = num;
          }
        }
      });
    }

    let nextSeq = maxSeq + 1;
    let digits = Math.max(4, String(nextSeq).length);
    let candidateCode = `${codePrefix}-${nextSeq.toString().padStart(digits, '0')}`;

    // Safety loop: guarantee uniqueness before returning
    while (await this.checkCodeExists(candidateCode, null, { excludeApprovalId: resolvedExcludeId, checkPending: true })) {
      nextSeq++;
      digits = Math.max(4, String(nextSeq).length);
      candidateCode = `${codePrefix}-${nextSeq.toString().padStart(digits, '0')}`;
    }

    return candidateCode;
  },
};

module.exports = ItemsRepo;
