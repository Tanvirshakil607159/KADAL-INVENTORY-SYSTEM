const { dbPrepare, dbTransaction, getSupabase, isCloudEnabled } = require('../connection');
const { isSubcontractItem, matchesScope } = require('../../../shared/subcontract-utils');
const { fetchAllRows } = require('../../utils/cloud-fetch');

function parseId(id) {
  if (id === undefined || id === null || id === 'undefined' || id === 'null') return null;
  if (typeof id === 'object') {
    if (id.id !== undefined) id = id.id; // handle case where object is passed
    else return null;
  }
  const val = Number(id);
  if (isNaN(val) || val <= 0) return null;
  return val;
}

const WarehousesRepo = {
  async getAll(includeInactive = false) {
    if (isCloudEnabled()) {
      let query = getSupabase().from('warehouses').select('*');
      if (!includeInactive) query = query.eq('is_active', true);
      const { data, error } = await query.order('name');
      if (error) throw error;
      return data;
    }
    const where = includeInactive ? '' : 'WHERE is_active = 1';
    return dbPrepare(`SELECT * FROM warehouses ${where} ORDER BY name`).all();
  },

  async getById(id) {
    const parsedId = parseId(id);
    if (!parsedId) return null;
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('warehouses').select('*').eq('id', parsedId).single();
      if (error) throw error;
      return data;
    }
    return dbPrepare('SELECT * FROM warehouses WHERE id = ?').get(parsedId);
  },

  async create({ name, code, address, is_default = 0 }) {
    const finalCode = code || await this.getNextCode();
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('warehouses').insert([{ name, code: finalCode, address, is_default, is_active: 1 }]).select().single();
      if (error) throw error;
      return data.id;
    }
    const info = dbPrepare('INSERT INTO warehouses (name, code, address, is_default, is_active) VALUES (?, ?, ?, ?, 1)').run(name, finalCode, address, is_default);
    return Number(info.lastInsertRowid);
  },

  async update(id, { name, code, address, is_default }) {
    const parsedId = parseId(id);
    if (!parsedId) throw new Error('Invalid warehouse ID');
    if (isCloudEnabled()) {
      const updateData = { name, code, address };
      if (is_default !== undefined) updateData.is_default = is_default;
      const { error } = await getSupabase().from('warehouses').update(updateData).eq('id', parsedId);
      if (error) throw error;
      return true;
    }
    
    let query = 'UPDATE warehouses SET name = ?, code = ?, address = ?';
    let params = [name, code, address];
    
    if (is_default !== undefined) {
      query += ', is_default = ?';
      params.push(is_default);
    }
    
    query += ' WHERE id = ?';
    params.push(parsedId);
    
    return dbPrepare(query).run(...params);
  },

  async delete(id) {
    const parsedId = parseId(id);
    if (!parsedId) throw new Error('Invalid warehouse ID');
    if (isCloudEnabled()) {
      const { error } = await getSupabase().from('warehouses').update({ is_active: 0 }).eq('id', parsedId).eq('is_default', 0);
      if (error) throw error;
      return true;
    }
    // Only soft delete if it's not the default warehouse
    return dbPrepare('UPDATE warehouses SET is_active = 0 WHERE id = ? AND is_default = 0').run(parsedId);
  },

  async getStockByItem(itemId) {
    const parsedItemId = parseId(itemId);
    if (!parsedItemId) return [];
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase()
        .from('warehouse_stock')
        .select('*, warehouses(name, code)')
        .eq('item_id', parsedItemId);
      if (error) throw error;
      return data.map(d => ({
        ...d,
        warehouse_name: d.warehouses?.name,
        warehouse_code: d.warehouses?.code
      }));
    }
    return dbPrepare(`
      SELECT ws.*, w.name as warehouse_name, w.code as warehouse_code 
      FROM warehouse_stock ws 
      JOIN warehouses w ON ws.warehouse_id = w.id 
      WHERE ws.item_id = ?
    `).all(parsedItemId);
  },

  async getStockByWarehouse(warehouseId, filters = {}) {
    const parsedWarehouseId = parseId(warehouseId);
    if (!parsedWarehouseId) return [];
    if (isCloudEnabled()) {
      const data = await fetchAllRows(getSupabase()
        .from('warehouse_stock')
        .select('*, items(name, item_code, notes, current_stock, unit)')
        .eq('warehouse_id', parsedWarehouseId)
        .order('item_id'), { orderById: false });
      return (data || [])
        .filter(d => matchesScope(isSubcontractItem(d.items), filters))
        .map(d => ({
          ...d,
          item_name: d.items?.name,
          item_code: d.items?.item_code,
          global_stock: d.items?.current_stock,
          unit: d.items?.unit
        }));
    }
    return dbPrepare(`
      SELECT ws.*, i.name as item_name, i.item_code as item_code, i.notes as item_notes, i.current_stock as global_stock, i.unit 
      FROM warehouse_stock ws 
      JOIN items i ON ws.item_id = i.id 
      WHERE ws.warehouse_id = ?
    `).all(parsedWarehouseId).filter(d => matchesScope(isSubcontractItem({ item_code: d.item_code, notes: d.item_notes }), filters));
  },

  async setStock(warehouseId, itemId, quantity) {
    const parsedWarehouseId = parseId(warehouseId);
    const parsedItemId = parseId(itemId);
    if (!parsedWarehouseId || !parsedItemId) throw new Error('Invalid warehouseId or itemId');
    if (isCloudEnabled()) {
      const { error } = await getSupabase()
        .from('warehouse_stock')
        .upsert({ warehouse_id: parsedWarehouseId, item_id: parsedItemId, quantity, updated_at: new Date().toISOString() }, { onConflict: 'warehouse_id,item_id' });
      if (error) throw error;
      return true;
    }
    return dbPrepare(`
      INSERT INTO warehouse_stock (warehouse_id, item_id, quantity) 
      VALUES (?, ?, ?) 
      ON CONFLICT(warehouse_id, item_id) 
      DO UPDATE SET quantity = excluded.quantity, updated_at = CURRENT_TIMESTAMP
    `).run(parsedWarehouseId, parsedItemId, quantity);
  },

  async adjustStock(warehouseId, itemId, delta) {
    const parsedWarehouseId = parseId(warehouseId);
    const parsedItemId = parseId(itemId);
    if (!parsedWarehouseId || !parsedItemId) throw new Error('Invalid warehouseId or itemId');
    if (isCloudEnabled()) {
      // Only write if the quantity is still the one just read, so two PCs cannot overwrite each other
      const supabase = getSupabase();
      for (let attempt = 0; attempt < 6; attempt++) {
        const { data: current, error: readError } = await supabase.from('warehouse_stock').select('quantity')
          .eq('warehouse_id', parsedWarehouseId).eq('item_id', parsedItemId).maybeSingle();
        if (readError) throw readError;
        const newQty = (Number(current?.quantity) || 0) + Number(delta);
        if (newQty < 0) throw new Error('Insufficient stock in the warehouse');
        const updated_at = new Date().toISOString();
        if (!current) {
          const { error } = await supabase.from('warehouse_stock')
            .insert([{ warehouse_id: parsedWarehouseId, item_id: parsedItemId, quantity: newQty, updated_at }]);
          if (!error) return true;
          if (error.code !== '23505') throw error;
          continue;
        }
        const { data: saved, error } = await supabase.from('warehouse_stock').update({ quantity: newQty, updated_at })
          .eq('warehouse_id', parsedWarehouseId).eq('item_id', parsedItemId).eq('quantity', current.quantity).select('warehouse_id');
        if (error) throw error;
        if (saved && saved.length) return true;
      }
      throw new Error('This item is being changed on another PC. Please try again.');
    }
    return dbPrepare(`
      INSERT INTO warehouse_stock (warehouse_id, item_id, quantity) 
      VALUES (?, ?, ?) 
      ON CONFLICT(warehouse_id, item_id) 
      DO UPDATE SET quantity = quantity + excluded.quantity, updated_at = CURRENT_TIMESTAMP
    `).run(parsedWarehouseId, parsedItemId, delta);
  },

  /** Warehouse used when a movement does not name one: the saved default, else the one marked default. */
  async getDefaultId() {
    const SettingsRepo = require('./settings');
    const saved = parseId(SettingsRepo.get('default_warehouse_id'));
    const active = await this.getAll() || [];
    // The saved id may belong to this PC's local database, so it only counts if that warehouse exists here
    const chosen = active.find(w => Boolean(w.is_default)) || active.find(w => Number(w.id) === saved) || active[0];
    return chosen ? chosen.id : 1;
  },

  /**
   * Apply a stock change to a warehouse and make the item's warehouse quantities add up to
   * items.current_stock. The named warehouse is changed first; any difference left over (for
   * example stock that moved before warehouses were tracked) goes to the default warehouse.
   */
  async syncItemToStock(itemId, { warehouseId = null, delta = 0 } = {}) {
    const parsedItemId = parseId(itemId);
    if (!parsedItemId) return;
    let item;
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('items').select('current_stock').eq('id', parsedItemId).maybeSingle();
      if (error) throw error;
      item = data;
    } else {
      item = dbPrepare('SELECT current_stock FROM items WHERE id = ?').get(parsedItemId);
    }
    if (!item) return;
    const target = Math.max(0, Number(item.current_stock) || 0);
    const defaultId = parseId(await this.getDefaultId());
    const chosenId = parseId(warehouseId) || defaultId;

    const rows = await this.getStockByItem(parsedItemId);
    const before = new Map(rows.map(r => [Number(r.warehouse_id), Number(r.quantity) || 0]));
    const qty = new Map(before);
    const add = (id, amount) => qty.set(id, Math.max(0, (qty.get(id) || 0) + amount));
    const total = () => [...qty.values()].reduce((sum, q) => sum + q, 0);

    if (delta) add(chosenId, Number(delta));
    let diff = target - total();
    if (diff > 0) {
      add(defaultId, diff);
    } else if (diff < 0) {
      const others = [...qty.keys()].filter(id => id !== defaultId).sort((a, b) => qty.get(b) - qty.get(a));
      for (const id of [defaultId, ...others]) {
        const take = Math.min(qty.get(id) || 0, -diff);
        if (take > 0) { add(id, -take); diff += take; }
        if (diff >= -1e-6) break;
      }
    }

    for (const [id, quantity] of qty) {
      const rounded = Math.round(quantity * 1e6) / 1e6;
      if (rounded !== before.get(id)) await this.setStock(id, parsedItemId, rounded);
    }
  },

  async getNextCode() {
    let allCodes = [];
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase()
        .from('warehouses')
        .select('code')
        .like('code', 'WH-%');
      if (error) throw error;
      allCodes = (data || []).map(w => w.code);
    } else {
      const all = dbPrepare("SELECT code FROM warehouses WHERE code LIKE 'WH-%'").all();
      allCodes = all.map(w => w.code);
    }

    let maxSeq = 0;
    allCodes.forEach(code => {
      const parts = code.split('-');
      const lastPart = parts[parts.length - 1];
      const num = parseInt(lastPart, 10);
      if (!isNaN(num) && /^\d+$/.test(lastPart)) {
        if (num > maxSeq) maxSeq = num;
      }
    });

    return `WH-${(maxSeq + 1).toString().padStart(2, '0')}`;
  }
};

module.exports = WarehousesRepo;

