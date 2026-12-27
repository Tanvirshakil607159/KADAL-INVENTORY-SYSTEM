const ItemsRepo = require('../database/repositories/items');
const StockTransactionsRepo = require('../database/repositories/stock-transactions');
const ItemPriceTiersRepo = require('../database/repositories/item-price-tiers');
const AuditLogsRepo = require('../database/repositories/audit-logs');
const FinanceRepo = require('../database/repositories/finance');
const SettingsRepo = require('../database/repositories/settings');
const AuthService = require('./auth-service');
const StockService = require('./stock-service');

// In-memory mutex per item to serialize stock movements on the same item and eliminate race conditions
const itemMovementLocks = new Map();
async function withItemLock(itemId, fn) {
  const parsedId = Number(itemId);
  const previous = itemMovementLocks.get(parsedId) || Promise.resolve();
  const run = previous.then(fn);
  const settled = run.catch(() => {});
  itemMovementLocks.set(parsedId, settled);
  try {
    return await run;
  } finally {
    if (itemMovementLocks.get(parsedId) === settled) itemMovementLocks.delete(parsedId);
  }
}

// Idempotency: the screen sends a fresh requestId per Save click. A repeat of the same requestId
// (double submit / retry) is ignored; different requests are always recorded, even if identical.
const recentRequestIds = new Map(); // requestId -> { at, result }
const REQUEST_ID_TTL_MS = 10 * 60 * 1000;
function rememberRequest(requestId, result) {
  const now = Date.now();
  for (const [key, entry] of recentRequestIds) {
    if (now - entry.at > REQUEST_ID_TTL_MS) recentRequestIds.delete(key);
  }
  recentRequestIds.set(requestId, { at: now, result });
}

async function assertValidItemOrderStylePurchase(data) {
  if (!data) return;
  const { assertNoLeadingOrTrailingSpaces } = await import('../../shared/order-style-purchase-validation.mjs');
  assertNoLeadingOrTrailingSpaces([
    { key: 'styleName', label: 'Style Name', value: data.styleName },
    { key: 'purchaseNo', label: 'Purchase No', value: data.purchaseNo },
    { key: 'orderNumber', label: 'Order Number', value: data.orderNumber },
  ]);
}

const InventoryService = {
  async getAll(filters) { return await ItemsRepo.getAll(filters); },
  async getById(id) { return await ItemsRepo.getById(id); },
  async search(query, filters) { return await ItemsRepo.search(query, filters); },
  async updateTier(tierId, data) {
    const user = AuthService.getCurrentUser();
    const role = user?.roleName || user?.role_name || '';
    if (role !== 'Admin' && role !== 'Super Admin') {
      throw new Error('Only Admin or Super Admin can directly edit stock-in price tiers.');
    }
    const quantity = Number(data?.quantity);
    const unitPrice = Number(data?.unit_price);
    if (!Number.isFinite(quantity) || quantity < 0) throw new Error('Quantity must be 0 or more');
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new Error('Unit price must be 0 or more');

    const tier = await ItemPriceTiersRepo.getById(tierId);
    if (!tier) throw new Error('This price tier no longer exists. Please close and open the window again.');
    return await withItemLock(tier.item_id, async () => {
      await ItemPriceTiersRepo.updateTier(tierId, { ...data, quantity, unit_price: unitPrice });
      const difference = quantity - Number(tier.quantity || 0);
      if (difference !== 0) {
        const { stockBefore, stockAfter } = await ItemsRepo.changeStock(tier.item_id, difference, { clampToZero: true });
        await StockService.syncFollowers(tier.item_id, { delta: stockAfter - stockBefore });
        await StockTransactionsRepo.create({
          itemId: tier.item_id, type: difference > 0 ? 'IN' : 'OUT', quantity: Math.abs(stockAfter - stockBefore),
          stockBefore, stockAfter, unitPrice, currency: data.currency, conversionRate: data.conversion_rate,
          reference: 'Price tier edited',
          notes: `Tier quantity changed from ${tier.quantity} to ${quantity}`, createdBy: user?.id,
        });
      }
      await AuditLogsRepo.create({
        userId: user?.id, action: 'UPDATE', entityType: 'item_price_tier', entityId: tier.item_id,
        oldValue: { tierId, quantity: tier.quantity, unitPrice: tier.unit_price, currency: tier.currency },
        newValue: { tierId, quantity, unitPrice, currency: data.currency },
      });
      return true;
    });
  },

  async create(data) {
    await assertValidItemOrderStylePurchase(data);
    const user = AuthService.getCurrentUser();
    
    // intercept Merchandiser item creation
    if (user?.roleName === 'Merchandiser') {
       const ApprovalService = require('./approval-service');
       if (data.categoryId) {
          const CategoriesRepo = require('../database/repositories/categories');
          const cat = await CategoriesRepo.getById(data.categoryId);
          if (cat) data.categoryName = cat.name;
       }
       if (data.supplierId) {
          const SuppliersRepo = require('../database/repositories/suppliers');
          const supp = await SuppliersRepo.getById(data.supplierId);
          if (supp) data.supplierName = supp.name;
       }
       // Don't save code, generate upon approval
       delete data.itemCode;
       
       if (data.sourceType === 'PRODUCTION') {
         // Factory production items go straight to Admin approval
         return await ApprovalService.createRequest('CREATE_ITEM', data);
       } else {
         // Source/Import items go to Pending Items for Inventory user to add Opening Stock
         return await ApprovalService.createRequest('PENDING_ITEM', data);
       }
    }

    // Check if the code already exists (or is pending approval)
    // We automatically resolve collisions instead of throwing an error to handle multiple users working at once
    const isSub = Boolean(data.isSubcontract || data.is_subcontract || /^SC-\d+/i.test(data.itemCode || ''));
    let attempts = 0;
    while (data.itemCode && await ItemsRepo.checkCodeExists(data.itemCode) && attempts < 10) {
      const oldCode = data.itemCode;
      data.itemCode = await ItemsRepo.getNextCode(null, { subcontract: isSub });
      console.warn(`[InventoryService] Initial code collision: "${oldCode}" taken. Automatically using: "${data.itemCode}"`);
      attempts++;
    }
    const isAdmin = user?.roleName === 'Admin' || user?.roleName === 'Super Admin';
    if (!isAdmin) {
      const requireApproval = SettingsRepo.get('require_inventory_approval') === 'true';
      if (requireApproval) {
        const ApprovalService = require('./approval-service');
        // Enrich data for better approval UI
        if (data.categoryId) {
          const CategoriesRepo = require('../database/repositories/categories');
          const cat = await CategoriesRepo.getById(data.categoryId);
          if (cat) data.categoryName = cat.name;
        }
        if (data.supplierId) {
          const SuppliersRepo = require('../database/repositories/suppliers');
          const supp = await SuppliersRepo.getById(data.supplierId);
          if (supp) data.supplierName = supp.name;
        }
        return await ApprovalService.createRequest('CREATE_ITEM', data);
      }
    }
    return await this._executeCreate(data);
  },

  async _executeCreate(data, options = {}) {
    if (!data.name) throw new Error('Item name is required');
    await assertValidItemOrderStylePurchase(data);
    
    const isSub = Boolean(data.isSubcontract || data.is_subcontract || /^SC-\d+/i.test(data.itemCode || ''));
    if (!data.itemCode) {
      data.itemCode = await ItemsRepo.getNextCode(options.excludeApprovalId, { subcontract: isSub });
    }

    // Check if the code already exists (common in approval race conditions)
    // We use a loop to be 100% sure we get a unique code
    let attempts = 0;
    while (await ItemsRepo.checkCodeExists(data.itemCode, null, { excludeApprovalId: options.excludeApprovalId, checkPending: false }) && attempts < 15) {
      const oldCode = data.itemCode;
      data.itemCode = await ItemsRepo.getNextCode(options.excludeApprovalId, { subcontract: isSub });
      console.warn(`[InventoryService] Item code collision: "${oldCode}" already exists. Using new code: "${data.itemCode}"`);
      attempts++;
    }

    const id = await ItemsRepo.create(data);
    
    // Create opening stock transaction if applicable
    if (data.openingStock && Number(data.openingStock) > 0) {
      const scClient = data.subcontractClient || data.subcontract_client || '';
      const scRef = data.subcontractRef || data.subcontract_ref || '';
      const openRef = isSub
        ? (scRef ? `Client Challan: ${scRef}` : 'Client Raw Material In')
        : 'Opening Stock';
      const openNotes = isSub
        ? (scClient ? `Client-provided raw material from ${scClient}` : 'Client-provided raw material')
        : 'Initial stock entry';
      try {
        await StockTransactionsRepo.create({
          itemId: id, 
          type: 'IN', 
          quantity: Number(data.openingStock), 
          stockBefore: 0,
          stockAfter: Number(data.openingStock), 
          reference: openRef, 
          notes: openNotes,
          createdBy: AuthService.getCurrentUser()?.id,
        });
      } catch (err) {
        console.error(`[InventoryService] Failed to create opening stock transaction for item ${id}:`, err.message);
        // We don't throw here to avoid failing the whole item creation, 
        // but it's a critical missing track.
      }
      
      await StockService.syncFollowers(id, { delta: Number(data.openingStock) });
    }
    AuditLogsRepo.create({ userId: AuthService.getCurrentUser()?.id, action: 'CREATE', entityType: 'item', entityId: id, newValue: data });
    return { success: true, id };
  },

  async update(id, data) {
    await assertValidItemOrderStylePurchase(data);
    const user = AuthService.getCurrentUser();
    const role = user?.roleName || user?.role_name || '';
    const isAdmin = role === 'Admin' || role === 'Super Admin';
    if (!isAdmin) {
      const ApprovalService = require('./approval-service');
      const existing = await ItemsRepo.getById(id);
      if (!existing) throw new Error('Item not found');
      if (!data.name) throw new Error('Item name is required');

      // Enrich data for better approval UI
      if (data.categoryId) {
        const CategoriesRepo = require('../database/repositories/categories');
        const cat = await CategoriesRepo.getById(data.categoryId);
        if (cat) data.categoryName = cat.name;
      }
      if (data.supplierId) {
        const SuppliersRepo = require('../database/repositories/suppliers');
        const supp = await SuppliersRepo.getById(data.supplierId);
        if (supp) data.supplierName = supp.name;
      }

      return await ApprovalService.createRequest('UPDATE_ITEM', { id, data, oldData: existing });
    }
    return await this._executeUpdate(id, data);
  },

  async _executeUpdate(id, data) {
    const existing = await ItemsRepo.getById(id);
    if (!existing) throw new Error('Item not found');
    if (!data.name) throw new Error('Item name is required');
    await assertValidItemOrderStylePurchase(data);
    await ItemsRepo.update(id, data);
    await FinanceRepo.syncItemUpdates(id, data, existing);
    AuditLogsRepo.create({ userId: AuthService.getCurrentUser()?.id, action: 'UPDATE', entityType: 'item', entityId: id, oldValue: { name: existing.name }, newValue: data });
    return { success: true };
  },

  async delete(id) {
    const existing = await ItemsRepo.getById(id);
    if (!existing) throw new Error('Item not found');
    await ItemsRepo.delete(id);
    AuditLogsRepo.create({ userId: AuthService.getCurrentUser()?.id, action: 'DELETE', entityType: 'item', entityId: id });
    return { success: true };
  },

  async addStockMovement(data) {
    const user = AuthService.getCurrentUser();
    const isAdmin = user?.roleName === 'Admin' || user?.roleName === 'Super Admin';
    if (!isAdmin) {
      const requireApproval = SettingsRepo.get('require_inventory_approval') === 'true';
      if (requireApproval) {
        const ApprovalService = require('./approval-service');
        const item = await ItemsRepo.getById(data.itemId);
        const enrichedData = {
          ...data,
          itemName: data.itemName || item?.name,
          itemCode: data.itemCode || item?.item_code,
          orderNumber: data.orderNumber || item?.order_number,
          color: data.color || item?.color,
          size: data.size || item?.size,
          orderQuantity: data.orderQuantity ?? item?.order_quantity,
          currentStock: data.currentStock ?? item?.current_stock,
          unit: data.unit || item?.unit,
        };
        return await ApprovalService.createRequest('STOCK_MOVEMENT', enrichedData);
      }
    }
    return await this._executeStockMovement(data);
  },

  async _executeStockMovement({ itemId, type, quantity, reference, notes, warehouseId, unitPrice, currency, conversionRate, requestId }) {
    return await withItemLock(itemId, async () => {
      const user = AuthService.getCurrentUser();
      const numQty = Number(quantity);
      const isAdjustment = type === 'ADJUSTMENT';
      if (!['IN', 'OUT', 'ADJUSTMENT'].includes(type)) throw new Error('Invalid transaction type');
      if (quantity === '' || quantity === null || !Number.isFinite(numQty) || numQty < 0 || (numQty === 0 && !isAdjustment)) {
        throw new Error(isAdjustment ? 'Adjusted stock must be 0 or more' : 'Quantity must be greater than 0');
      }

      // 1. Duplicate prevention BEFORE mutating any stock or tiers
      if (requestId) {
        const seen = recentRequestIds.get(requestId);
        if (seen) return { ...seen.result, duplicatePrevented: true };
      }
      const FourSecsAgo = new Date(Date.now() - 4000).toISOString();
      // Without a requestId (older callers) fall back to the 4-second double-click heuristic
      if (!requestId) try {
        const recentTxns = await StockTransactionsRepo.getAll({
          itemId,
          type,
          dateFrom: FourSecsAgo
        });
        const duplicate = (recentTxns || []).find(t => 
          Number(t.quantity) === numQty &&
          (t.reference || null) === (reference || null) &&
          (!user?.id || t.created_by === user.id)
        );
        if (duplicate) {
          console.warn(`[InventoryService] Rapid duplicate stock movement prevented for item ${itemId} (matched tx #${duplicate.id})`);
          const currentItem = await ItemsRepo.getById(itemId);
          return { success: true, stockAfter: currentItem.current_stock, transactionId: duplicate.id, duplicatePrevented: true };
        }
      } catch (checkErr) {
        console.warn('[InventoryService] Warning checking recent txns:', checkErr.message);
      }

      const item = await ItemsRepo.getById(itemId);
      if (!item) throw new Error('Item not found');

      const restockPrice = unitPrice !== undefined && unitPrice !== null && unitPrice !== '' ? Number(unitPrice) : Number(item.unit_price || 0);
      const curr = currency || item.currency || 'BDT';
      const convRate = conversionRate !== undefined ? conversionRate : item.conversion_rate;

      // 2. Change the stock; price tiers and warehouse stock follow it
      const delta = type === 'IN' ? numQty : type === 'OUT' ? -numQty : numQty - (Number(item.current_stock) || 0);
      const { stockBefore, stockAfter } = await StockService.move(itemId, delta, {
        warehouseId,
        price: type === 'IN' ? { unitPrice: restockPrice, currency: curr, conversionRate: convRate } : null,
      });
      if (type === 'IN' && curr === 'USD' && convRate !== null && convRate !== undefined) {
        try {
          await ItemsRepo.updateConversionRate(itemId, convRate);
        } catch (e) {
          console.warn('[InventoryService] Failed to update item conversion rate:', e.message);
        }
      }
      
      const txnId = await StockTransactionsRepo.create({
        itemId, type, quantity: numQty, stockBefore, stockAfter, reference, notes,
        unitPrice: type === 'IN' ? restockPrice : item.unit_price,
        currency: curr,
        conversionRate: convRate,
        createdBy: user?.id,
      });
      const result = { success: true, stockAfter, transactionId: txnId };
      if (requestId) rememberRequest(requestId, result);
      return result;
    });
  },

  async reconcileItemStock(itemId) {
    const parsedId = Number(itemId);
    if (!parsedId) return { success: false, error: 'Invalid item ID' };
    const item = await ItemsRepo.getById(parsedId);
    if (!item) return { success: false, error: 'Item not found' };

    // Stock is the source of truth: bring the price tiers in line with it, never the reverse.
    const before = await ItemPriceTiersRepo.getActiveByItem(parsedId);
    const tierSum = before.reduce((acc, t) => acc + Number(t.quantity || 0), 0);
    if (Math.abs(tierSum - Number(item.current_stock)) > 0.001) {
      await ItemPriceTiersRepo.syncItemToStock(parsedId);
      return { success: true, reconciled: true, oldTierTotal: tierSum, newTierTotal: Number(item.current_stock), currentStock: item.current_stock };
    }
    return { success: true, reconciled: false, currentStock: item.current_stock };
  },

  async getTransactions(filters) { return await StockTransactionsRepo.getAll(filters); },
};
module.exports = InventoryService;
