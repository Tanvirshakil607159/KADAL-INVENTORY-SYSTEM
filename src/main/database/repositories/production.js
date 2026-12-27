const { dbPrepare, getSupabase, isCloudEnabled } = require('../connection');
const IssuesRepo = require('./issues');
const StockTransactionsRepo = require('./stock-transactions');
const { fetchAllRows } = require('../../utils/cloud-fetch');
const { isSubcontractIssue, matchesScope } = require('../../../shared/subcontract-utils');
// Loaded on use: the service itself requires repositories
const StockService = () => require('../../services/stock-service');

const ProductionRepo = {
  async getAll(filters = {}) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      let query = supabase.from('factory_production').select(`
        *,
        issues (issue_id, recipient_name, issue_date, remarks)
      `).order('created_at', { ascending: false });

      const data = await fetchAllRows(query);

      // Extract distinct target product item IDs
      const productItemIds = [...new Set((data || []).map(r => r.product_item_id).filter(Boolean))];
      const itemsMap = {};

      if (productItemIds.length > 0) {
        const chunkSize = 500;
        for (let i = 0; i < productItemIds.length; i += chunkSize) {
          const chunk = productItemIds.slice(i, i + chunkSize);
          const { data: itemsChunk, error: iErr } = await supabase
            .from('items')
            .select('id, item_code, name, style_name, purchase_no, order_number, size, color, buyer_name, unit, category_id, categories(name)')
            .in('id', chunk);
          if (iErr) throw iErr;
          (itemsChunk || []).forEach(it => {
            itemsMap[it.id] = it;
          });
        }
      }

      return data.map(r => {
        const prodItem = itemsMap[r.product_item_id];
        const isSub = isSubcontractIssue({ issue_id: r.issues?.issue_id, remarks: r.issues?.remarks });
        return {
          ...r,
          is_subcontract: isSub,
          isSubcontract: isSub,
          issue_id: r.issues?.issue_id,
          recipient_name: r.issues?.recipient_name,
          issue_date: r.issues?.issue_date,
          product_code: prodItem?.item_code || '',
          product_name: r.product_name || prodItem?.name || '',
          style_name: prodItem?.style_name || '',
          purchase_no: prodItem?.purchase_no || '',
          order_number: prodItem?.order_number || '',
          size: prodItem?.size || '',
          color: prodItem?.color || '',
          buyer_name: prodItem?.buyer_name || '',
          unit: prodItem?.unit || 'pcs',
          category_id: prodItem?.category_id || null,
          category_name: prodItem?.categories?.name || ''
        };
      }).filter(r => matchesScope(r.is_subcontract, filters));
    }

    return dbPrepare(`
      SELECT fp.*, iss.issue_id, iss.recipient_name, iss.issue_date, iss.remarks as issue_remarks,
        COALESCE(NULLIF(fp.product_name, ''), it.name) as product_name,
        it.item_code as product_code,
        it.style_name,
        it.purchase_no,
        it.order_number,
        it.size,
        it.color,
        it.buyer_name,
        COALESCE(NULLIF(it.unit, ''), 'pcs') as unit,
        it.category_id,
        cat.name as category_name
      FROM factory_production fp
      JOIN issues iss ON fp.issue_id = iss.id
      LEFT JOIN items it ON fp.product_item_id = it.id
      LEFT JOIN categories cat ON it.category_id = cat.id
      ORDER BY fp.created_at DESC
    `).all().map(r => {
      const isSub = isSubcontractIssue({ issue_id: r.issue_id, remarks: r.issue_remarks });
      return { ...r, is_subcontract: isSub, isSubcontract: isSub };
    }).filter(r => matchesScope(r.is_subcontract, filters));
  },

  async getById(id) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const { data, error } = await supabase.from('factory_production').select(`
        *,
        issues (issue_id, recipient_name, issue_date)
      `).eq('id', id).single();
      if (error) throw error;

      let productCode = '';
      let productName = data.product_name;
      let styleName = '';
      let purchaseNo = '';
      let orderNumber = '';
      let size = '';
      let color = '';
      let buyerName = '';
      let unit = 'pcs';
      if (data.product_item_id) {
        const { data: itemRow } = await supabase.from('items')
          .select('item_code, name, style_name, purchase_no, order_number, size, color, buyer_name, unit')
          .eq('id', data.product_item_id)
          .maybeSingle();
        if (itemRow) {
          productCode = itemRow.item_code || '';
          if (!productName) productName = itemRow.name;
          styleName = itemRow.style_name || '';
          purchaseNo = itemRow.purchase_no || '';
          orderNumber = itemRow.order_number || '';
          size = itemRow.size || '';
          color = itemRow.color || '';
          buyerName = itemRow.buyer_name || '';
          unit = itemRow.unit || 'pcs';
        }
      }

      return {
        ...data,
        issue_id: data.issues?.issue_id,
        recipient_name: data.issues?.recipient_name,
        issue_date: data.issues?.issue_date,
        product_code: productCode,
        product_name: productName,
        style_name: styleName,
        purchase_no: purchaseNo,
        order_number: orderNumber,
        size: size,
        color: color,
        buyer_name: buyerName,
        unit: unit
      };
    }
    return dbPrepare(`
      SELECT fp.*, iss.issue_id, iss.recipient_name, iss.issue_date,
        COALESCE(NULLIF(fp.product_name, ''), it.name) as product_name,
        it.item_code as product_code,
        it.style_name,
        it.purchase_no,
        it.order_number,
        it.size,
        it.color,
        it.buyer_name,
        COALESCE(NULLIF(it.unit, ''), 'pcs') as unit
      FROM factory_production fp
      JOIN issues iss ON fp.issue_id = iss.id
      LEFT JOIN items it ON fp.product_item_id = it.id
      WHERE fp.id = ?
    `).get(id);
  },

  /** Record one produced product. Same rules as createBatch, for callers that log a single product. */
  async create({ issueId, productItemId, productName, productionQuantity, wastageQuantity, items, remarks, createdBy }) {
    const result = await this.createBatch({
      issueId,
      producedProducts: [{ productItemId, productName, productionQuantity, wastageQuantity }],
      items, remarks, createdBy,
    });
    return result.id;
  },

  /**
   * Record a production batch: finished products go into stock, the raw material used is taken
   * off the issue, and unused raw material goes back into stock. All of it is applied or none of it:
   * if a step fails, the steps already done are undone.
   */
  async createBatch({ issueId, producedProducts, items, remarks, createdBy }) {
    return await withIssueLock(issueId, async () => {
      const products = producedProducts || [];
      const lines = items || [];
      const consumedItemsStr = JSON.stringify(lines);

      // A double click sends the very same batch again within moments. Skip it as a whole.
      const repeatOf = await findRepeatedBatch(issueId, products, consumedItemsStr);
      if (repeatOf) {
        console.warn(`[ProductionRepo] Repeated production entry ignored for issue ${issueId}`);
        return { success: true, id: repeatOf, duplicatePrevented: true };
      }

      const undo = [];
      try {
        let firstProdId = null;
        for (let i = 0; i < products.length; i++) {
          const p = products[i];
          const quantity = Number(p.productionQuantity) || 0;
          const prodId = await insertProduction({
            issue_id: issueId,
            product_item_id: p.productItemId,
            product_name: p.productName,
            production_quantity: quantity,
            wastage_quantity: Number(p.wastageQuantity) || 0,
            balance_quantity: quantity,
            consumed_items: i === 0 ? consumedItemsStr : '[]',
          });
          undo.push(() => deleteProductionRow(prodId));
          if (i === 0) firstProdId = prodId;

          if (quantity > 0) {
            const { stockBefore, stockAfter } = await StockService().move(p.productItemId, quantity);
            undo.push(() => StockService().move(p.productItemId, -quantity, { clampToZero: true }));
            const txId = await StockTransactionsRepo.create({
              itemId: p.productItemId, type: 'IN', quantity, stockBefore, stockAfter,
              reference: `Production: PRD-${prodId}`,
              notes: remarks || `Produced from Issue #${issueId}`,
              createdBy,
            });
            undo.push(() => StockTransactionsRepo.deleteById(txId));
          }
        }

        for (const line of lines) {
          const change = {
            consumed: Number(line.consumedQty) || 0,
            wastage: Number(line.wastageQty) || 0,
            returned: Number(line.returnQty) || 0,
          };
          const issueItem = await IssuesRepo.changeProductionQtys(line.issueItemId, change);
          undo.push(() => IssuesRepo.changeProductionQtys(line.issueItemId, {
            consumed: -change.consumed, wastage: -change.wastage, returned: -change.returned,
          }));

          if (change.returned > 0) {
            const { stockBefore, stockAfter } = await StockService().move(issueItem.item_id, change.returned);
            undo.push(() => StockService().move(issueItem.item_id, -change.returned, { clampToZero: true }));
            const txId = await StockTransactionsRepo.create({
              itemId: issueItem.item_id, type: 'IN', quantity: change.returned, stockBefore, stockAfter,
              reference: `Production Return: PRD-${firstProdId}`,
              notes: `Returned from Factory under Production Batch PRD-${firstProdId}`,
              createdBy,
            });
            undo.push(() => StockTransactionsRepo.deleteById(txId));
          }
        }

        await IssuesRepo.updateStatus(issueId);
        return { success: true, id: firstProdId };
      } catch (err) {
        for (const step of undo.reverse()) {
          try { await step(); } catch (e) { console.error('[ProductionRepo] Undo step failed:', e.message); }
        }
        throw err;
      }
    });
  },

  async delete(id, deletedBy = null) {
    const prod = await this.getById(id);
    if (!prod) throw new Error('Production record not found');
    const internalIssueId = await getInternalIssueId(id);
    let consumedItems = [];
    try { consumedItems = prod.consumed_items ? JSON.parse(prod.consumed_items) : []; } catch (e) { consumedItems = []; }

    // Delete the record first: a second click then finds nothing and cannot reverse the stock twice
    const deleted = await deleteProductionRow(id);
    if (!deleted) throw new Error('Production record not found');

    const reverse = async (itemId, quantity, notes) => {
      if (!itemId || !(quantity > 0)) return;
      const { stockBefore, stockAfter } = await StockService().move(itemId, -quantity, { clampToZero: true });
      await StockTransactionsRepo.create({
        itemId, type: 'OUT', quantity: stockBefore - stockAfter, stockBefore, stockAfter,
        reference: 'Production Deleted', notes, createdBy: deletedBy,
      });
    };

    await reverse(prod.product_item_id, Number(prod.production_quantity), `Reversed stock for deleted Production ID: PRD-${id}`);
    for (const line of consumedItems) {
      const returned = Number(line.returnQty) || 0;
      let issueItem;
      try {
        issueItem = await IssuesRepo.changeProductionQtys(line.issueItemId, {
          consumed: -(Number(line.consumedQty) || 0), wastage: -(Number(line.wastageQty) || 0), returned: -returned,
        });
      } catch (e) {
        console.warn('[ProductionRepo] Issue line no longer exists:', line.issueItemId, e.message);
        continue;
      }
      await reverse(issueItem.item_id, returned, `Reversed raw material return for deleted Production ID: PRD-${id}`);
    }

    if (internalIssueId) await IssuesRepo.updateStatus(internalIssueId);
    return true;
  }
};

// Two entries for the same issue are handled one after the other
const issueLocks = new Map();
async function withIssueLock(issueId, fn) {
  const key = String(issueId);
  const previous = issueLocks.get(key) || Promise.resolve();
  const run = previous.catch(() => {}).then(fn);
  const settled = run.catch(() => {});
  issueLocks.set(key, settled);
  try {
    return await run;
  } finally {
    if (issueLocks.get(key) === settled) issueLocks.delete(key);
  }
}

const REPEAT_WINDOW_MS = 5000;
async function findRepeatedBatch(issueId, products, consumedItemsStr) {
  if (products.length === 0) return null;
  const first = products[0];
  const since = new Date(Date.now() - REPEAT_WINDOW_MS).toISOString();
  let rows;
  if (isCloudEnabled()) {
    const { data, error } = await getSupabase().from('factory_production')
      .select('id, product_item_id, production_quantity, consumed_items')
      .eq('issue_id', issueId).gte('created_at', since);
    if (error) return null;
    rows = data || [];
  } else {
    rows = dbPrepare('SELECT id, product_item_id, production_quantity, consumed_items FROM factory_production WHERE issue_id = ? AND datetime(created_at) >= datetime(?)')
      .all(issueId, since);
  }
  const has = (p, consumed) => rows.find(r =>
    Number(r.product_item_id) === Number(p.productItemId) &&
    Number(r.production_quantity) === (Number(p.productionQuantity) || 0) &&
    r.consumed_items === consumed);
  const match = has(first, consumedItemsStr);
  if (!match) return null;
  return products.slice(1).every(p => has(p, '[]')) ? match.id : null;
}

async function insertProduction(row) {
  if (isCloudEnabled()) {
    const { data, error } = await getSupabase().from('factory_production').insert([row]).select().single();
    if (error) throw error;
    return data.id;
  }
  const cols = Object.keys(row);
  return dbPrepare(`INSERT INTO factory_production (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...cols.map(c => row[c] ?? null)).lastInsertRowid;
}

/** Returns true when a row was really deleted. */
async function deleteProductionRow(id) {
  if (isCloudEnabled()) {
    const { data, error } = await getSupabase().from('factory_production').delete().eq('id', id).select('id');
    if (error) throw error;
    return (data || []).length > 0;
  }
  return dbPrepare('DELETE FROM factory_production WHERE id = ?').run(id).changes > 0;
}

async function getInternalIssueId(id) {
  if (isCloudEnabled()) {
    const { data, error } = await getSupabase().from('factory_production').select('issue_id').eq('id', id).maybeSingle();
    if (error) throw error;
    return data?.issue_id;
  }
  return dbPrepare('SELECT issue_id FROM factory_production WHERE id = ?').get(id)?.issue_id;
}

module.exports = ProductionRepo;
