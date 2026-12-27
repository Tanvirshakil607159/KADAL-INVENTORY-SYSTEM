const ItemsRepo = require('../database/repositories/items');
const ItemPriceTiersRepo = require('../database/repositories/item-price-tiers');
const WarehousesRepo = require('../database/repositories/warehouses');

/**
 * The one place that changes an item's stock.
 * items.current_stock is the source of truth; price tiers and warehouse stock follow it.
 */
const StockService = {
  /**
   * Add (delta > 0) or remove (delta < 0) stock. Refuses to go below zero unless `clampToZero` is set.
   * `price` ({ unitPrice, currency, conversionRate }) puts incoming stock in its own price tier.
   * Returns the stock before and after this change.
   */
  async move(itemId, delta, { price = null, warehouseId = null, clampToZero = false } = {}) {
    const change = Number(delta);
    if (!Number.isFinite(change)) throw new Error('Invalid stock quantity');
    const result = await ItemsRepo.changeStock(itemId, change, { clampToZero });
    const applied = result.stockAfter - result.stockBefore;

    if (applied > 0 && price) {
      await ItemPriceTiersRepo.addStockTier(itemId, applied, price.unitPrice, price.currency, price.conversionRate);
    } else if (applied < 0) {
      await ItemPriceTiersRepo.deductStockFIFO(itemId, -applied);
    }
    await this.syncFollowers(itemId, { warehouseId, delta: applied });
    return result;
  },

  /** Bring price tiers and warehouse stock in line with current_stock. Never fails the movement itself. */
  async syncFollowers(itemId, { warehouseId = null, delta = 0 } = {}) {
    try {
      await ItemPriceTiersRepo.syncItemToStock(itemId);
    } catch (e) {
      console.warn('[StockService] Price tier sync failed for item', itemId, e.message);
    }
    try {
      await WarehousesRepo.syncItemToStock(itemId, { warehouseId, delta });
    } catch (e) {
      console.warn('[StockService] Warehouse sync failed for item', itemId, e.message);
    }
  },

  /** Undo a list of completed moves ({ itemId, quantity }), newest first. */
  async restore(deductions) {
    for (const d of [...deductions].reverse()) {
      try {
        await this.move(d.itemId, d.quantity);
      } catch (e) {
        console.error('[StockService] Could not restore stock for item', d.itemId, e.message);
      }
    }
  },
};

module.exports = StockService;
