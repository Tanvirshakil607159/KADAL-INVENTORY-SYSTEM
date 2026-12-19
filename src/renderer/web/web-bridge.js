import { dayStartIso, dayEndIso } from '../utils/dateRange';
import { getSupabase, isCloudEnabled } from './supabase-client';
import { fetchMonthlyStockMovementSupabase } from '../../shared/monthly-stock-movement.mjs';
import { stripColorFromDescription } from '../../shared/pi-item-sync.mjs';
import { assertNoLeadingOrTrailingSpaces } from '../../shared/order-style-purchase-validation.mjs';
import {
  isSubcontractItem,
  isSubcontractPi,
  isSubcontractIssue,
  isSubcontractGatePass,
  encodeSubcontractText,
  stripSubcontractTags,
  matchesScope,
} from '../../shared/subcontract-utils.mjs';
import bcrypt from 'bcryptjs';
import { inventoryApi, fetchAll } from './inventory-api';
import { challansApi } from './challans-api';
import { syncTiersToStock } from './tier-sync';
import { getWebUser, isAdminUser, getSettingValue, queueApproval, getTotalDelivered, desktopOnly } from './approval-policy';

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

// Helper to wrap Supabase calls in the same response format as IPC
async function wrap(fn) {
  try {
    const data = await fn();
    return { success: true, data };
  } catch (err) {
    console.error('[WebBridge Error]', err.message);
    return { success: false, error: err.message };
  }
}

// Helper to parse JSON fields safely that might already be parsed objects (Supabase client auto-parses JSON columns)
function safeParseJSON(val, fallback = {}) {
  if (typeof val === 'object' && val !== null) {
    return val;
  }
  try {
    return val ? JSON.parse(val) : fallback;
  } catch (err) {
    console.error('[WebBridge] JSON parse failed:', err, 'for value:', val);
    return fallback;
  }
}

function formatBridgePoStyle(it) {
  if (!it) return { poStyle: '-', purchaseNo: '', combined: '-' };
  let val = it.po_style_no || it.poStyleNo || '';
  const po = it.order_number || it.orderNumber || '';
  const style = it.style_name || it.styleName || '';
  let purchase = it.purchase_no || it.purchaseNo || it.purchase_number || it.purchaseNumber || '';

  if (!purchase && val) {
    const match = val.match(/Purchase(?:\s*No)?\s*[:=]\s*([^\n;]+)/i);
    if (match) purchase = match[1].trim();
  }

  let cleanVal = val;
  if (cleanVal && cleanVal !== '-') {
    cleanVal = cleanVal.replace(/\s*\/\s*Purchase(?:\s*No)?\s*[:=]\s*[^\n;]+/i, '').trim();
    if (po && !cleanVal.toLowerCase().includes('order:') && !cleanVal.toLowerCase().includes('po:') && !cleanVal.includes(po)) {
      cleanVal = `Order: ${po} / ` + cleanVal.replace(/^Style:\s*/i, 'Style: ');
    }
    cleanVal = cleanVal.replace(/^PO:\s*/i, 'Order: ').replace(/\s*\/\s*PO:\s*/gi, ' / Order: ');
  } else {
    const parts = [];
    if (po) parts.push(`Order: ${po}`);
    if (style) parts.push(`Style: ${style}`);
    cleanVal = parts.length > 0 ? parts.join(' / ') : '-';
  }

  let combinedVal = cleanVal;
  if (purchase && !combinedVal.toLowerCase().includes('purchase')) {
    combinedVal = combinedVal !== '-'
      ? `${combinedVal} / Purchase No: ${purchase}`
      : `Purchase No: ${purchase}`;
  }

  return {
    poStyle: cleanVal || '-',
    purchaseNo: purchase || '',
    combined: combinedVal || '-'
  };
}

// ---- Server-side account functions (supabase_security_lockdown.sql) ----
// Return undefined when the database does not have them yet, so the old path is used.
async function accountRpc(name, params) {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc(name, params);
  if (error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || ''))) return undefined;
  if (error) throw new Error(error.message || `${name} failed`);
  return data;
}
const sessionToken = () => getWebUser()?.sessionToken || null;
const USER_COLUMNS = 'id, username, full_name, role_id, is_active, last_login, created_at, custom_permissions';

// ---- Approval routing (same rules as the desktop services) ----
// Payload objects being executed by an approved request (skip the approval check for them only)
const approvedMovements = new WeakSet();
const approvedPis = new WeakSet();
const approvedPiUpdates = new WeakSet();
const webRequestIds = new Map(); // stock movement requestId -> result (idempotency per browser tab)
const approvedRequisitions = new WeakSet();

// Next requisition number, skipping numbers already shown on requests waiting for approval
async function nextRequisitionNo(supabase, prefix) {
  const { data: existing, error } = await supabase.from('requisitions').select('requisition_no').like('requisition_no', `${prefix}-%`);
  if (error) throw error;
  let max = 0;
  (existing || []).forEach(r => {
    const num = parseInt((r.requisition_no || '').split('-').pop(), 10);
    if (!isNaN(num) && num > max) max = num;
  });
  const { data: pending } = await supabase.from('approvals').select('data').eq('type', 'CREATE_REQUISITION').eq('status', 'PENDING');
  (pending || []).forEach(a => {
    let d = a.data;
    try { if (typeof d === 'string') d = JSON.parse(d); } catch (e) { d = {}; }
    const no = d?.requisitionNo || '';
    if (!no.startsWith(`${prefix}-`)) return;
    const num = parseInt(no.split('-').pop(), 10);
    if (!isNaN(num) && num > max) max = num;
  });
  return `${prefix}-${String(max + 1).padStart(4, '0')}`;
}

async function createChallanWithPolicy(data, { skipApproval = false } = {}) {
  if (!String(data?.receiverName || '').trim()) throw new Error('Receiver name is required');
  const truckNumber = String(data?.truckNumber ?? data?.truck_number ?? data?.trackNumber ?? data?.track_number ?? '').trim();
  if (!truckNumber) throw new Error('Truck Number is required');
  const normalizedData = { ...data, truckNumber };

  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const user = getWebUser();
  if (!skipApproval && !isAdminUser(user)) {
    if (await getSettingValue(supabase, 'require_challan_approval') === 'true') {
      return await queueApproval(supabase, 'CREATE_CHALLAN', normalizedData, user);
    }
    for (const item of (normalizedData.items || [])) {
      const itemId = item.itemId || item.item_id;
      const { data: dbItem } = await supabase.from('items').select('order_quantity').eq('id', itemId).maybeSingle();
      const orderQty = Number(dbItem?.order_quantity) || 0;
      if (orderQty > 0 && (await getTotalDelivered(supabase, itemId)) + Number(item.quantity) > orderQty) {
        return await queueApproval(supabase, 'CREATE_CHALLAN', normalizedData, user);
      }
    }
  }
  return await challansApi.create(normalizedData);
}

async function stockMovementNeedsApproval(supabase, data) {
  const user = getWebUser();
  if (isAdminUser(user)) return null;
  if (await getSettingValue(supabase, 'require_inventory_approval') !== 'true') return null;
  const { data: item } = await supabase.from('items')
    .select('name, item_code, order_number, color, size, order_quantity, current_stock, unit').eq('id', data.itemId).maybeSingle();
  return await queueApproval(supabase, 'STOCK_MOVEMENT', {
    ...data,
    itemName: data.itemName || item?.name,
    itemCode: data.itemCode || item?.item_code,
    orderNumber: data.orderNumber || item?.order_number,
    color: data.color || item?.color,
    size: data.size || item?.size,
    orderQuantity: data.orderQuantity ?? item?.order_quantity,
    currentStock: data.currentStock ?? item?.current_stock,
    unit: data.unit || item?.unit,
  }, user);
}

function assertWebItemOrderStylePurchase(data) {
  if (!data) return;
  assertNoLeadingOrTrailingSpaces([
    { key: 'styleName', label: 'Style Name', value: data.styleName },
    { key: 'purchaseNo', label: 'Purchase No', value: data.purchaseNo },
    { key: 'orderNumber', label: 'Order Number', value: data.orderNumber },
  ]);
}

async function createItemWithPolicy(data, { skipApproval = false } = {}) {
  assertWebItemOrderStylePurchase(data);
  const supabase = getSupabase();
  const user = getWebUser();
  const role = user?.roleName || user?.role_name;
  if (!skipApproval && role === 'Merchandiser') {
    const payload = { ...data };
    delete payload.itemCode; // generated on approval
    return await queueApproval(supabase, payload.sourceType === 'PRODUCTION' ? 'CREATE_ITEM' : 'PENDING_ITEM', payload, user);
  }
  if (!skipApproval && !isAdminUser(user) && await getSettingValue(supabase, 'require_inventory_approval') === 'true') {
    return await queueApproval(supabase, 'CREATE_ITEM', data, user);
  }
  const payload = { ...data };
  const isSub = Boolean(payload.isSubcontract || payload.is_subcontract || /^SC-\d+/i.test(payload.itemCode || ''));
  if (!payload.itemCode) payload.itemCode = await inventoryApi.items.getNextCode({ subcontract: isSub });
  return await inventoryApi.items.create(payload);
}

async function updateItemWithPolicy(id, data, { skipApproval = false } = {}) {
  assertWebItemOrderStylePurchase(data);
  const supabase = getSupabase();
  const user = getWebUser();
  if (!skipApproval && !isAdminUser(user)) {
    const { data: existing } = await supabase.from('items').select('*').eq('id', id).maybeSingle();
    if (!existing) throw new Error('Item not found');
    if (!data?.name) throw new Error('Item name is required');
    const enriched = { ...data };
    if (enriched.categoryId && !enriched.categoryName) {
      const { data: cat } = await supabase.from('categories').select('name').eq('id', enriched.categoryId).maybeSingle();
      if (cat?.name) enriched.categoryName = cat.name;
    }
    if (enriched.supplierId && !enriched.supplierName) {
      const { data: supp } = await supabase.from('suppliers').select('name').eq('id', enriched.supplierId).maybeSingle();
      if (supp?.name) enriched.supplierName = supp.name;
    }
    return await queueApproval(supabase, 'UPDATE_ITEM', { id, data: enriched, oldData: existing }, user);
  }
  return await inventoryApi.items.update(id, data);
}

export const webBridge = {
  isWeb: true,
  // Auth
  auth: {
    login: (username, password) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      // Password checked inside the database when the lockdown is installed (no hash in the browser)
      const rpcUser = await accountRpc('kadal_login', { p_username: username, p_password: password });
      if (rpcUser) {
        const currentUser = {
          id: rpcUser.id,
          username: rpcUser.username,
          fullName: rpcUser.full_name,
          roleId: rpcUser.role_id,
          roleName: rpcUser.role_name,
          role_name: rpcUser.role_name,
          permissions: safeParseJSON(rpcUser.permissions || '{}'),
          sessionToken: rpcUser.token,
        };
        sessionStorage.setItem('kadal_user', JSON.stringify(currentUser));
        return currentUser;
      }

      const { data: user, error } = await supabase
        .from('users')
        .select('*, roles(name, permissions)')
        .ilike('username', username)
        .maybeSingle();

      if (error) throw error;
      if (!user) throw new Error('Invalid username or password');
      if (!user.is_active) throw new Error('Account is deactivated');

      const valid = bcrypt.compareSync(password, user.password_hash);
      if (!valid) throw new Error('Invalid username or password');

      // Update last login
      await supabase.from('users').update({ last_login: new Date().toISOString() }).eq('id', user.id);

      const currentUser = {
        id: user.id,
        username: user.username,
        fullName: user.full_name,
        roleId: user.role_id,
        roleName: user.roles?.name,
        permissions: safeParseJSON(user.custom_permissions || user.roles?.permissions || '{}'),
      };

      sessionStorage.setItem('kadal_user', JSON.stringify(currentUser));
      return currentUser;
    }),
    logout: () => wrap(async () => {
      const tok = sessionToken();
      if (tok) { try { await accountRpc('kadal_logout', { p_token: tok }); } catch (e) { /* ignore */ } }
      sessionStorage.removeItem('kadal_user');
      return true;
    }),
    getCurrentUser: () => wrap(async () => {
      const saved = sessionStorage.getItem('kadal_user');
      return saved ? JSON.parse(saved) : null;
    }),
    syncSession: (user) => wrap(async () => {
      sessionStorage.setItem('kadal_user', JSON.stringify(user));
      return true;
    }),
    changePassword: (userId, oldPw, newPw) => wrap(async () => {
      const me = getWebUser();
      if (me?.sessionToken && Number(me.id) === Number(userId)) {
        const done = await accountRpc('kadal_change_password', { p_token: me.sessionToken, p_old: oldPw, p_new: newPw });
        if (done !== undefined) return true;
      }
      const supabase = getSupabase();
      const { data: user, error } = await supabase.from('users').select('password_hash').eq('id', userId).single();
      if (error) throw error;
      if (!bcrypt.compareSync(oldPw, user.password_hash)) throw new Error('Current password incorrect');
      const hash = bcrypt.hashSync(newPw, 10);
      await supabase.from('users').update({ password_hash: hash }).eq('id', userId);
      return true;
    })
  },

  // Settings
  settings: {
    getAll: () => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) {
        // Return local storage settings as fallback
        const settings = {};
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          settings[key] = localStorage.getItem(key);
        }
        return settings;
      }
      const { data, error } = await supabase.from('settings').select('*');
      if (error) throw error;
      const settings = {};
      data.forEach(s => { settings[s.key] = s.value; });
      // Merge with localStorage (for URL/Key)
      settings.supabase_url = localStorage.getItem('supabase_url');
      settings.supabase_key = localStorage.getItem('supabase_key');
      return settings;
    }),
    get: (key) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return localStorage.getItem(key);
      const { data, error } = await supabase.from('settings').select('value').eq('key', key).maybeSingle();
      if (error) throw error;
      return data?.value || localStorage.getItem(key);
    }),
    set: (key, value) => wrap(async () => {
      localStorage.setItem(key, value);
      const supabase = getSupabase();
      if (supabase) {
        await supabase.from('settings').upsert({ key, value });
      }
      return true;
    }),
    setBulk: (settings) => wrap(async () => {
      const supabase = getSupabase();
      const entries = Object.entries(settings);
      for (const [key, value] of entries) {
        localStorage.setItem(key, value);
        if (supabase) await supabase.from('settings').upsert({ key, value });
      }
      return true;
    })
  },

  // Users
  users: {
    getAll: () => wrap(async () => {
      // Explicit columns: never fetch password hashes into the browser
      const { data, error } = await getSupabase().from('users').select(`${USER_COLUMNS}, roles(name)`).order('full_name');
      if (error) throw error;
      return data.map(u => ({ ...u, roleName: u.roles?.name, role_name: u.roles?.name }));
    }),
    create: (data) => wrap(async () => {
      const tok = sessionToken();
      if (tok) {
        const id = await accountRpc('kadal_save_user', {
          p_token: tok, p_id: null, p_username: data.username, p_password: data.password, p_full_name: data.fullName,
          p_role_id: data.roleId, p_custom_permissions: data.customPermissions || '', p_is_active: true,
        });
        if (id !== undefined) return id;
      }
      const hash = bcrypt.hashSync(data.password, 10);
      const { data: inserted, error } = await getSupabase().from('users').insert([{
        username: data.username,
        password_hash: hash,
        full_name: data.fullName,
        role_id: data.roleId,
        custom_permissions: data.customPermissions || null,
        is_active: true
      }]).select().single();
      if (error) throw error;
      return inserted.id;
    }),
    update: (id, data) => wrap(async () => {
      const tok = sessionToken();
      if (tok) {
        const done = await accountRpc('kadal_save_user', {
          p_token: tok, p_id: id, p_username: null, p_password: data.password || null, p_full_name: data.fullName ?? null,
          p_role_id: data.roleId ?? null, p_custom_permissions: data.customPermissions === undefined ? null : (data.customPermissions || ''), p_is_active: null,
        });
        if (done !== undefined) return true;
      }
      const supabase = getSupabase();
      const { error } = await supabase.from('users').update({
        full_name: data.fullName, role_id: data.roleId, custom_permissions: data.customPermissions || null, updated_at: new Date().toISOString(),
      }).eq('id', id);
      if (error) throw error;
      if (data.password) {
        const { error: pErr } = await supabase.from('users').update({ password_hash: bcrypt.hashSync(data.password, 10) }).eq('id', id);
        if (pErr) throw pErr;
      }
      return true;
    }),
    toggleActive: (id) => wrap(async () => {
      const supabase = getSupabase();
      const { data: target, error: tErr } = await supabase.from('users').select('id, username, is_active').eq('id', id).single();
      if (tErr) throw tErr;
      if (['admin', 'superadmin'].includes((target.username || '').toLowerCase()) && target.is_active) {
        throw new Error(`The ${target.username} user cannot be deactivated.`);
      }
      const tok = sessionToken();
      if (tok) {
        const done = await accountRpc('kadal_save_user', {
          p_token: tok, p_id: id, p_username: null, p_password: null, p_full_name: null,
          p_role_id: null, p_custom_permissions: null, p_is_active: !target.is_active,
        });
        if (done !== undefined) return true;
      }
      const { error } = await supabase.from('users').update({ is_active: !target.is_active, updated_at: new Date().toISOString() }).eq('id', id);
      if (error) throw error;
      return true;
    }),
    delete: (id) => wrap(async () => {
      const tok = sessionToken();
      if (tok) {
        const done = await accountRpc('kadal_delete_user', { p_token: tok, p_id: id });
        if (done !== undefined) return true;
      }
      const supabase = getSupabase();
      const { data: target } = await supabase.from('users').select('username').eq('id', id).maybeSingle();
      if (['admin', 'superadmin'].includes((target?.username || '').toLowerCase())) {
        throw new Error(`The ${target.username} user cannot be deleted to prevent system lockout.`);
      }
      const { error } = await supabase.from('users').delete().eq('id', id);
      if (error) throw error;
      return true;
    }),
  },

  // Buyers
  buyers: {
    getAll: () => wrap(async () => {
      const { data, error } = await getSupabase().from('buyers').select('*').order('name');
      if (error) throw error;
      return data;
    }),
  },

  // Categories
  categories: {
    getAll: () => wrap(inventoryApi.categories.getAll),
    create: (data) => wrap(() => inventoryApi.categories.create(data)),
    delete: (id) => wrap(() => inventoryApi.categories.delete(id)),
  },

  units: {
    getAll: () => wrap(async () => {
      const { data, error } = await getSupabase().from('units').select('*').order('name');
      if (error) throw error;
      return data;
    }),
  },

  suppliers: {
    getAll: () => wrap(inventoryApi.suppliers.getAll),
    create: (data) => wrap(() => inventoryApi.suppliers.create(data)),
  },

  items: {
    getAll: (filters) => wrap(() => inventoryApi.items.getAll(filters)),
    getById: (id) => wrap(() => inventoryApi.items.getById(id)),
    create: (data) => wrap(() => createItemWithPolicy(data)),
    update: (id, data) => wrap(() => updateItemWithPolicy(id, data)),
    delete: (id) => wrap(() => inventoryApi.items.delete(id)),
    getNextCode: (options) => wrap(() => inventoryApi.items.getNextCode(options)),
    updateTier: (tierId, data) => wrap(async () => {
      if (!isAdminUser(getWebUser())) {
        throw new Error('Only Admin or Super Admin can directly edit stock-in price tiers.');
      }
      return await inventoryApi.items.updateTier(tierId, data);
    }),
    reconcileStock: (itemId) => wrap(async () => {
      const parsedId = Number(itemId);
      if (!parsedId) return { success: false, error: 'Invalid item ID' };
      const supabase = getSupabase();
      const { data: item } = await supabase.from('items').select('id, current_stock').eq('id', parsedId).single();
      if (!item) return { success: false, error: 'Item not found' };
      // Stock is the source of truth: bring the price tiers in line with it, never the reverse.
      const { data: activeTiers } = await supabase.from('item_price_tiers').select('quantity').eq('item_id', parsedId).gt('quantity', 0);
      const tierSum = (activeTiers || []).reduce((acc, t) => acc + Number(t.quantity || 0), 0);
      if (Math.abs(tierSum - Number(item.current_stock)) > 0.001) {
        await syncTiersToStock(supabase, parsedId);
        return { success: true, reconciled: true, oldTierTotal: tierSum, newTierTotal: Number(item.current_stock), currentStock: item.current_stock };
      }
      return { success: true, reconciled: false, currentStock: item.current_stock };
    }),
    getDistinctValues: (filters) => wrap(() => inventoryApi.items.getDistinctValues(filters)),
  },

  // Stock
  stock: {
    addMovement: (rawData) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const data = { ...rawData, quantity: Number(rawData?.quantity) };
      if (!(data.quantity > 0) && data.type !== 'ADJUSTMENT') throw new Error('Quantity must be greater than 0');
      if (!approvedMovements.has(rawData)) {
        const queued = await stockMovementNeedsApproval(supabase, data);
        if (queued) return queued;
      }
      const { data: item, error: itemErr } = await supabase.from('items').select('current_stock, unit_price, currency, conversion_rate').eq('id', data.itemId).single();
      if (itemErr) throw itemErr;
      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;

      // Duplicate prevention. With a requestId (sent per Save click) only a resend of the same
      // request is ignored; without one, fall back to the 4-second double-click heuristic.
      if (data.requestId && webRequestIds.has(data.requestId)) {
        return { ...webRequestIds.get(data.requestId), duplicatePrevented: true };
      }
      const FourSecsAgo = new Date(Date.now() - 4000).toISOString();
      let dupQuery = supabase.from('stock_transactions')
        .select('id, stock_after')
        .eq('item_id', data.itemId)
        .eq('type', data.type)
        .eq('quantity', data.quantity)
        .gte('created_at', FourSecsAgo);
      if (user?.id) dupQuery = dupQuery.eq('created_by', user.id);
      if (data.reference) dupQuery = dupQuery.eq('reference', data.reference);
      const { data: duplicates } = data.requestId ? { data: [] } : await dupQuery;

      if (duplicates && duplicates.length > 0) {
        console.warn('[WebBridge] Duplicate transaction blocked for item', data.itemId);
        return { success: true, stockAfter: duplicates[0].stock_after, duplicatePrevented: true };
      }

      const stockBefore = Number(item.current_stock) || 0;
      let stockAfter = stockBefore;
      const restockPrice = data.unitPrice !== undefined && data.unitPrice !== null && data.unitPrice !== '' ? Number(data.unitPrice) : Number(item.unit_price || 0);
      const curr = data.currency || item.currency || 'BDT';
      const convRate = data.conversionRate !== undefined ? data.conversionRate : item.conversion_rate;

      if (data.type === 'IN') {
        stockAfter = stockBefore + data.quantity;
        try {
          let tierQuery = supabase.from('item_price_tiers')
            .select('*')
            .eq('item_id', data.itemId)
            .eq('unit_price', restockPrice)
            .eq('currency', curr)
            .gt('quantity', 0);

          if (curr === 'USD') {
            if (convRate !== null && convRate !== undefined) tierQuery = tierQuery.eq('conversion_rate', convRate);
            else tierQuery = tierQuery.is('conversion_rate', null);
          }

          const { data: existingTiers } = await tierQuery
            .order('created_at', { ascending: false })
            .limit(1);

          if (existingTiers && existingTiers.length > 0) {
            await supabase.from('item_price_tiers')
              .update({ quantity: Number(existingTiers[0].quantity) + data.quantity, updated_at: new Date().toISOString() })
              .eq('id', existingTiers[0].id);
          } else {
            await supabase.from('item_price_tiers').insert([{
              item_id: data.itemId,
              quantity: data.quantity,
              unit_price: restockPrice,
              currency: curr,
              conversion_rate: convRate
            }]);
          }
        } catch (e) { }
      } else if (data.type === 'OUT') {
        stockAfter = stockBefore - data.quantity;
        if (stockAfter < 0) {
          throw new Error(`Insufficient stock. Available: ${stockBefore}, Requested: ${data.quantity}`);
        }
        try {
          const { data: tiers } = await supabase.from('item_price_tiers')
            .select('*')
            .eq('item_id', data.itemId)
            .gt('quantity', 0)
            .order('created_at', { ascending: true });
          if (tiers) {
            let rem = data.quantity;
            for (const t of tiers) {
              if (rem <= 0) break;
              const tQty = Number(t.quantity);
              if (tQty <= rem) {
                await supabase.from('item_price_tiers').update({ quantity: 0, updated_at: new Date().toISOString() }).eq('id', t.id);
                rem -= tQty;
              } else {
                await supabase.from('item_price_tiers').update({ quantity: tQty - rem, updated_at: new Date().toISOString() }).eq('id', t.id);
                rem = 0;
                break;
              }
            }
          }
        } catch (e) { }
      } else if (data.type === 'ADJUSTMENT') {
        stockAfter = data.quantity;
      } else {
        throw new Error('Invalid movement type');
      }

      const itemUpdates = { current_stock: stockAfter, updated_at: new Date().toISOString() };
      if (data.type === 'IN' && curr === 'USD' && convRate !== null && convRate !== undefined) {
        itemUpdates.conversion_rate = convRate;
      }
      await supabase.from('items').update(itemUpdates).eq('id', data.itemId);
      // Keep FIFO price tiers in line with stock (stock is the source of truth)
      try { await syncTiersToStock(supabase, data.itemId); } catch (e) { console.warn('[WebBridge] tier sync failed', e?.message); }

      const { error: txErr } = await supabase.from('stock_transactions').insert([{
        item_id: data.itemId,
        type: data.type,
        quantity: data.quantity,
        stock_before: stockBefore,
        stock_after: stockAfter,
        unit_price: data.type === 'IN' ? restockPrice : item.unit_price,
        currency: curr,
        conversion_rate: convRate,
        reference: data.reference || null,
        notes: data.notes || null,
        created_by: user?.id || null
      }]);
      if (txErr) throw txErr;

      const movementResult = { success: true, stockAfter };
      if (data.requestId) webRequestIds.set(data.requestId, movementResult);
      return movementResult;
    }),
    getTransactions: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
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

      const { data, error } = await query.order('created_at', { ascending: false }).limit(1000);
      if (error) throw error;

      const mapped = data.map(st => ({
        ...st,
        item_name: st.items?.name,
        item_code: st.items?.item_code,
        item_unit: st.items?.unit,
        unit_price: st.items?.unit_price,
        currency: st.items?.currency,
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
    }),
  },

  // Challans
  challans: {
    getAll: (filters) => wrap(() => challansApi.getAll(filters)),
    getById: (id) => wrap(() => challansApi.getById(id)),
    getByNumber: (number) => wrap(() => challansApi.getByNumber(number)),
    create: (data) => wrap(() => createChallanWithPolicy(data)),
    getNextNumber: (options) => wrap(() => challansApi.getNextNumber(options)),
    getFieldSuggestions: (field, query = '') => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      const validFields = { receiverName: 'receiver_name', receiverContact: 'receiver_contact', receiverAddress: 'receiver_address', truckNumber: 'truck_number', trackNumber: 'truck_number', notes: 'notes' };
      const dbField = validFields[field];
      if (!dbField) return [];
      let blacklist = [];
      try {
        const raw = await getSettingValue(supabase, 'suggestion_blacklist');
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
        blacklist = parsed?.[field] || [];
      } catch (e) {}
      if (field === 'truckNumber' || field === 'trackNumber') {
        const qLower = String(query || '').toLowerCase();
        const { data } = await supabase.from('challans').select('*').order('challan_date', { ascending: false }).limit(300);
        const trucks = new Set();
        (data || []).forEach(r => {
          let tr = r.truck_number || r.track_number || '';
          if (!tr && r.notes) {
            const m = String(r.notes).match(/\[(?:TRUCK_NO|TRACK_NO):([^\]]+)\]/i);
            if (m && m[1]) tr = m[1].trim();
          }
          if (tr && (!qLower || tr.toLowerCase().includes(qLower))) trucks.add(tr);
        });
        return [...trucks].filter(v => !blacklist.includes(v)).sort().slice(0, 15);
      }
      const { data, error } = await supabase
        .from('challans')
        .select(dbField)
        .ilike(dbField, `%${query}%`)
        .not(dbField, 'is', null)
        .neq(dbField, '')
        .limit(30);
      if (error) return [];
      return [...new Set((data || []).map(r => r[dbField]))].filter(v => !blacklist.includes(v)).sort().slice(0, 15);
    }),
    deleteSuggestion: (field, value) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return false;
      const raw = await getSettingValue(supabase, 'suggestion_blacklist');
      let blacklist = {};
      try { blacklist = typeof raw === 'string' ? JSON.parse(raw) : (raw || {}); } catch (e) { blacklist = {}; }
      if (!blacklist[field]) blacklist[field] = [];
      if (!blacklist[field].includes(value)) {
        blacklist[field].push(value);
        await supabase.from('settings').upsert({ key: 'suggestion_blacklist', value: JSON.stringify(blacklist), updated_at: new Date().toISOString() }, { onConflict: 'key' });
      }
      return true;
    }),
    cancel: (id, reason) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      const { data: challan, error: cErr } = await supabase.from('challans').select('*, items:challan_items(*)').eq('id', id).single();
      if (cErr) throw cErr;
      if (challan.status === 'CANCELLED') throw new Error('Already cancelled');

      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;

      // Only flip ACTIVE -> CANCELLED; the rows returned tell us whether this call won a race
      const { data: flipped, error: updateErr } = await supabase.from('challans')
        .update({ status: 'CANCELLED', cancelled_by: user?.id || null, cancel_reason: reason, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('status', 'ACTIVE')
        .select('id');
      if (updateErr) throw updateErr;
      if (!flipped || flipped.length === 0) throw new Error('Challan already cancelled or not active');

      for (const item of (challan.items || [])) {
        const { data: dbItem } = await supabase.from('items').select('current_stock').eq('id', item.item_id).single();
        if (dbItem) {
          const stockBefore = dbItem.current_stock || 0;
          const stockAfter = stockBefore + item.quantity;
          await supabase.from('items').update({ current_stock: stockAfter }).eq('id', item.item_id);

          try { await syncTiersToStock(supabase, item.item_id); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }

          await supabase.from('stock_transactions').insert([{
            item_id: item.item_id,
            type: 'IN',
            quantity: item.quantity,
            stock_before: stockBefore,
            stock_after: stockAfter,
            challan_id: id,
            reference: `Challan Cancelled: ${challan.challan_number}`,
            notes: `Stock reversed. Reason: ${reason}`,
            created_by: user?.id || null
          }]);
        }
      }

      if (challan.pi_id) {
        try {
          const { data: allLinked } = await supabase.from('challans').select('id, challan_number').eq('pi_id', challan.pi_id).eq('status', 'ACTIVE');
          const ids = (allLinked || []).map(c => c.id);
          const numbers = (allLinked || []).map(c => c.challan_number).join(', ');
          await supabase.from('proforma_invoices').update({ challan_ids: ids, challan_numbers: numbers, updated_at: new Date().toISOString() }).eq('id', challan.pi_id);
        } catch (e) {
          console.warn('[web-bridge] Error updating PI after cancel:', e);
        }
      }

      return true;
    }),
    delete: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      const { data: challan, error: cErr } = await supabase.from('challans').select('*, items:challan_items(*)').eq('id', id).single();
      if (cErr) throw cErr;

      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;

      if (challan.status !== 'CANCELLED') {
        for (const item of (challan.items || [])) {
          const { data: dbItem } = await supabase.from('items').select('current_stock').eq('id', item.item_id).single();
          if (dbItem) {
            const stockBefore = dbItem.current_stock || 0;
            const stockAfter = stockBefore + item.quantity;
            await supabase.from('items').update({ current_stock: stockAfter }).eq('id', item.item_id);

            try { await syncTiersToStock(supabase, item.item_id); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }

            await supabase.from('stock_transactions').insert([{
              item_id: item.item_id,
              type: 'IN',
              quantity: item.quantity,
              stock_before: stockBefore,
              stock_after: stockAfter,
              reference: `Challan Deleted: ${challan.challan_number}`,
              notes: `Stock reversed due to permanent deletion.`,
              created_by: user?.id || null
            }]);
          }
        }
      }

      await supabase.from('stock_transactions').delete().eq('challan_id', id);
      await supabase.from('challan_items').delete().eq('challan_id', id);
      const { error: delErr } = await supabase.from('challans').delete().eq('id', id);
      if (delErr) throw delErr;

      if (challan.pi_id) {
        try {
          const { data: allLinked } = await supabase.from('challans').select('id, challan_number').eq('pi_id', challan.pi_id).eq('status', 'ACTIVE');
          const ids = (allLinked || []).map(c => c.id);
          const numbers = (allLinked || []).map(c => c.challan_number).join(', ');
          await supabase.from('proforma_invoices').update({ challan_ids: ids, challan_numbers: numbers, updated_at: new Date().toISOString() }).eq('id', challan.pi_id);
        } catch (e) {
          console.warn('[web-bridge] Error updating PI after delete:', e);
        }
      }

      return true;
    }),
    exportPdf: () => wrap(async () => { alert('PDF Export coming soon to web version'); return true; }),
    exportExcel: () => wrap(async () => { alert('Excel Export coming soon to web version'); return true; }),
    receive: (id, receiptData) => wrap(() => challansApi.receive(id, receiptData)),
    getPendingReceipt: (filters) => wrap(() => challansApi.getPendingReceipt(filters)),
    linkToPi: (challanId, piId) => wrap(async () => {
      const parsedChallanId = Number(challanId);
      const parsedPiId = Number(piId);
      if (!parsedChallanId || !parsedPiId) throw new Error('Invalid challanId or piId');
      const supabase = getSupabase();

      const { data: pi, error: pErr } = await supabase.from('proforma_invoices').select('*, items:proforma_invoice_items(*)').eq('id', parsedPiId).single();
      if (pErr || !pi) throw new Error(`PI #${parsedPiId} not found`);

      const { data: challan, error: cErr } = await supabase.from('challans').select('*, items:challan_items(*)').eq('id', parsedChallanId).single();
      if (cErr || !challan) throw new Error(`Challan #${parsedChallanId} not found`);

      await supabase.from('challans').update({ pi_id: parsedPiId, updated_at: new Date().toISOString() }).eq('id', parsedChallanId);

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
      return { success: true };
    }),
  },

  // Warehouses
  warehouses: {
    getAll: (includeInactive = false) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      let query = supabase.from('warehouses').select('*');
      if (!includeInactive) query = query.eq('is_active', true);
      const { data, error } = await query.order('name').limit(10000);
      if (error) throw error;
      return data;
    }),
    getById: (id) => wrap(async () => {
      const parsedId = parseId(id);
      if (!parsedId) return null;
      const supabase = getSupabase();
      if (!supabase) return null;
      const { data, error } = await supabase.from('warehouses').select('*').eq('id', parsedId).single();
      if (error) throw error;
      return data;
    }),
    create: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { name, code, address, is_default = 0 } = data;
      let finalCode = code;
      if (!finalCode) {
        const { data: list } = await supabase.from('warehouses').select('code').like('code', 'WH-%');
        const codes = (list || []).map(w => w.code);
        let maxSeq = 0;
        codes.forEach(c => {
          const parts = c.split('-');
          const lastPart = parts[parts.length - 1];
          const num = parseInt(lastPart, 10);
          if (!isNaN(num) && /^\d+$/.test(lastPart)) {
            if (num > maxSeq) maxSeq = num;
          }
        });
        finalCode = `WH-${(maxSeq + 1).toString().padStart(2, '0')}`;
      }
      const { data: inserted, error } = await supabase.from('warehouses').insert([{ name, code: finalCode, address, is_default, is_active: 1 }]).select().single();
      if (error) throw error;
      return inserted.id;
    }),
    update: (id, data) => wrap(async () => {
      const parsedId = parseId(id);
      if (!parsedId) throw new Error('Invalid warehouse ID');
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { name, code, address, is_default } = data;
      const updateData = { name, code, address };
      if (is_default !== undefined) updateData.is_default = is_default;
      const { error } = await supabase.from('warehouses').update(updateData).eq('id', parsedId);
      if (error) throw error;
      return true;
    }),
    delete: (id) => wrap(async () => {
      const parsedId = parseId(id);
      if (!parsedId) throw new Error('Invalid warehouse ID');
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { error } = await supabase.from('warehouses').update({ is_active: 0 }).eq('id', parsedId).eq('is_default', 0);
      if (error) throw error;
      return true;
    }),
    getStockByItem: (itemId) => wrap(async () => {
      const parsedItemId = parseId(itemId);
      if (!parsedItemId) return [];
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data, error } = await supabase
        .from('warehouse_stock')
        .select('*, warehouses(name, code)')
        .eq('item_id', parsedItemId)
        .limit(10000);
      if (error) throw error;
      return data.map(d => ({
        ...d,
        warehouse_name: d.warehouses?.name,
        warehouse_code: d.warehouses?.code
      }));
    }),
    getStockByWarehouse: (warehouseId) => wrap(async () => {
      const parsedWarehouseId = parseId(warehouseId);
      if (!parsedWarehouseId) return [];
      const supabase = getSupabase();
      if (!supabase) return [];
      const data = await fetchAll(supabase
        .from('warehouse_stock')
        .select('*, items(name, item_code, current_stock, unit)')
        .eq('warehouse_id', parsedWarehouseId));
      return data.map(d => ({
        ...d,
        item_name: d.items?.name,
        item_code: d.items?.item_code,
        global_stock: d.items?.current_stock,
        unit: d.items?.unit
      }));
    }),
    transferStock: (data) => wrap(async () => {
      const { fromWarehouseId, toWarehouseId, itemId, quantity, notes } = data;
      const parsedFromWh = parseId(fromWarehouseId);
      const parsedToWh = parseId(toWarehouseId);
      const parsedItemId = parseId(itemId);
      if (!parsedFromWh || !parsedToWh || !parsedItemId || !quantity || quantity <= 0) {
        throw new Error('Invalid transfer details');
      }
      if (parsedFromWh === parsedToWh) {
        throw new Error('Cannot transfer to the same warehouse');
      }
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      // 1. Verify source stock
      const { data: sourceStockList, error: listErr } = await supabase
        .from('warehouse_stock')
        .select('*, warehouses(name, code)')
        .eq('item_id', parsedItemId)
        .limit(10000);
      if (listErr) throw listErr;
      const sourceStockEntry = sourceStockList.find(s => s.warehouse_id === Number(parsedFromWh));
      if (!sourceStockEntry || sourceStockEntry.quantity < quantity) {
        throw new Error('Insufficient stock in source warehouse');
      }

      // Helper to adjust stock
      const adjustStock = async (whId, itId, delta) => {
        const { data: current } = await supabase.from('warehouse_stock').select('quantity').eq('warehouse_id', whId).eq('item_id', itId).maybeSingle();
        const newQty = (current?.quantity || 0) + delta;
        const { error } = await supabase
          .from('warehouse_stock')
          .upsert({ warehouse_id: whId, item_id: itId, quantity: newQty, updated_at: new Date().toISOString() }, { onConflict: 'warehouse_id,item_id' });
        if (error) throw error;
      };

      // 2. Deduct from source & add to destination
      await adjustStock(parsedFromWh, parsedItemId, -quantity);
      await adjustStock(parsedToWh, parsedItemId, quantity);

      // 3. Log transaction
      const { data: whFrom } = await supabase.from('warehouses').select('*').eq('id', parsedFromWh).single();
      const { data: whTo } = await supabase.from('warehouses').select('*').eq('id', parsedToWh).single();

      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;

      await supabase.from('stock_transactions').insert([{
        item_id: parsedItemId,
        type: 'TRANSFER',
        quantity,
        stock_before: sourceStockEntry.quantity,
        stock_after: sourceStockEntry.quantity - quantity,
        reference: `Transfer from ${whFrom.code} to ${whTo.code}`,
        notes: notes || `Transferred ${quantity} from ${whFrom.name} to ${whTo.name}`,
        created_by: user?.id || null
      }]);

      return true;
    }),
    getNextCode: () => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return 'WH-01';
      const { data, error } = await supabase
        .from('warehouses')
        .select('code')
        .like('code', 'WH-%');
      if (error) throw error;

      const codes = (data || []).map(w => w.code);
      let maxSeq = 0;
      codes.forEach(code => {
        const parts = code.split('-');
        const lastPart = parts[parts.length - 1];
        const num = parseInt(lastPart, 10);
        if (!isNaN(num) && /^\d+$/.test(lastPart)) {
          if (num > maxSeq) maxSeq = num;
        }
      });
      return `WH-${(maxSeq + 1).toString().padStart(2, '0')}`;
    })
  },

  // Reports
  reports: {
    stockReport: (filters) => wrap(() => inventoryApi.items.getAll(filters)),
    movementReport: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];

      let itemsQuery = supabase.from('items').select('*, categories(name)').eq('is_active', true).order('name');
      if (filters.search) {
        itemsQuery = itemsQuery.or(`name.ilike.%${filters.search}%,item_code.ilike.%${filters.search}%,style_name.ilike.%${filters.search}%,order_number.ilike.%${filters.search}%,purchase_no.ilike.%${filters.search}%`);
      }
      if (filters.styleName) itemsQuery = itemsQuery.eq('style_name', filters.styleName);
      if (filters.orderNumber) itemsQuery = itemsQuery.eq('order_number', filters.orderNumber);
      if (filters.purchaseNo) itemsQuery = itemsQuery.eq('purchase_no', filters.purchaseNo);
      if (filters.buyerName) itemsQuery = itemsQuery.eq('buyer_name', filters.buyerName);

      const items = await fetchAll(itemsQuery);

      let txQuery = supabase.from('stock_transactions').select('item_id, type, quantity');
      if (filters.dateFrom) txQuery = txQuery.gte('created_at', dayStartIso(filters.dateFrom));
      if (filters.dateTo) txQuery = txQuery.lte('created_at', dayEndIso(filters.dateTo));

      const txs = await fetchAll(txQuery);

      return items.map(i => {
        const itemTxs = (txs || []).filter(t => Number(t.item_id) === Number(i.id));
        const total_in = itemTxs.filter(t => t.type === 'IN').reduce((sum, t) => sum + (t.quantity || 0), 0);
        const total_out = itemTxs.filter(t => t.type === 'OUT').reduce((sum, t) => sum + (t.quantity || 0), 0);
        return {
          ...i,
          item_name: i.name,
          total_in,
          total_out
        };
      });
    }),
    monthlyStockMovementReport: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      return await fetchMonthlyStockMovementSupabase(supabase, filters, fetchAll);
    }),
    lowStockReport: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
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

      const data = await fetchAll(query);
      return data
        .filter(i => i.current_stock <= i.min_stock_level && i.min_stock_level > 0)
        .map(i => ({ ...i, category_name: i.categories?.name }))
        .sort((a, b) => (a.current_stock - a.min_stock_level) - (b.current_stock - b.min_stock_level));
    }),
    exportPdf: () => wrap(async () => { alert('PDF Report Export coming soon'); return true; }),
    exportExcel: () => wrap(async () => { alert('Excel Report Export coming soon'); return true; }),
  },

  // Roles
  roles: {
    getAll: () => wrap(async () => {
      const { data, error } = await getSupabase().from('roles').select('*').order('name');
      if (error) throw error;
      return data;
    }),
  },

  // Dashboard
  dashboard: {
    getStats: () => wrap(async () => {
      const supabase = getSupabase();
      const items = await fetchAll(supabase.from('items').select('current_stock, unit_price, currency, conversion_rate').eq('is_active', true));
      let totalBDT = 0;
      let totalUSD = 0;
      let tiersCalculated = false;
      try {
        const { data: tiers } = await supabase.from('item_price_tiers').select('quantity, unit_price, currency, conversion_rate').gt('quantity', 0);
        if (tiers && tiers.length > 0) {
          tiers.forEach(t => {
            const qty = Number(t.quantity) || 0;
            const price = Number(t.unit_price) || 0;
            const val = qty * price;
            if (t.currency === 'USD') {
              totalUSD += val;
              totalBDT += val * (Number(t.conversion_rate) || 1);
            } else {
              totalBDT += val;
            }
          });
          tiersCalculated = true;
        }
      } catch (e) { }

      if (!tiersCalculated) {
        items?.forEach(i => {
          const stock = Number(i.current_stock) || 0;
          const price = Number(i.unit_price) || 0;
          const val = stock * price;
          if (i.currency === 'USD') {
            totalUSD += val;
            totalBDT += val * (Number(i.conversion_rate) || 1);
          } else {
            totalBDT += val;
          }
        });
      }
      const stats = {
        totalItems: items?.length || 0,
        totalStock: items?.reduce((s, i) => s + (i.current_stock || 0), 0) || 0,
        totalValue: { BDT: totalBDT, USD: totalUSD },
        lowStockCount: 0
      };
      return stats;
    })
  },

  // Zones
  warehouseZones: {
    getByWarehouse: (warehouseId) => wrap(async () => {
      const parsedId = parseId(warehouseId);
      if (!parsedId) return [];
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data, error } = await supabase.from('warehouse_zones').select('*').eq('warehouse_id', parsedId).order('name');
      if (error) throw error;
      return data;
    }),
    create: (data) => wrap(async () => {
      const parsedWarehouseId = parseId(data.warehouse_id);
      if (!parsedWarehouseId) throw new Error('Invalid warehouse_id');
      const supabase = getSupabase();
      const { data: inserted, error } = await supabase.from('warehouse_zones').insert([{
        warehouse_id: parsedWarehouseId,
        name: data.name,
        type: data.type
      }]).select().single();
      if (error) throw error;
      return inserted.id;
    }),
    delete: (id) => wrap(async () => {
      const parsedId = parseId(id);
      if (!parsedId) throw new Error('Invalid zone ID');
      const supabase = getSupabase();
      const { error } = await supabase.from('warehouse_zones').delete().eq('id', parsedId);
      if (error) throw error;
      return true;
    }),
  },

  // Bins
  warehouseBins: {
    getByZone: (zoneId) => wrap(async () => {
      const parsedZoneId = parseId(zoneId);
      if (!parsedZoneId) return [];
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data, error } = await supabase.from('warehouse_bins').select('*').eq('zone_id', parsedZoneId).order('name');
      if (error) throw error;
      return data;
    }),
    getByWarehouse: (warehouseId) => wrap(async () => {
      const parsedId = parseId(warehouseId);
      if (!parsedId) return [];
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data, error } = await supabase.from('warehouse_bins').select('*, warehouse_zones!inner(warehouse_id)').eq('warehouse_zones.warehouse_id', parsedId);
      if (error) throw error;
      return data;
    }),
    create: (data) => wrap(async () => {
      const parsedZoneId = parseId(data.zone_id);
      if (!parsedZoneId) throw new Error('Invalid zone_id');
      const supabase = getSupabase();
      const { data: inserted, error } = await supabase.from('warehouse_bins').insert([{
        zone_id: parsedZoneId,
        barcode: data.barcode,
        name: data.name,
        capacity: data.capacity || 0
      }]).select().single();
      if (error) throw error;
      return inserted.id;
    }),
    delete: (id) => wrap(async () => {
      const parsedId = parseId(id);
      if (!parsedId) throw new Error('Invalid bin ID');
      const supabase = getSupabase();
      const { error } = await supabase.from('warehouse_bins').delete().eq('id', parsedId);
      if (error) throw error;
      return true;
    }),
  },

  // Bin Stock
  binStock: {
    getByBin: (binId) => wrap(async () => {
      const parsedBinId = parseId(binId);
      if (!parsedBinId) return [];
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data, error } = await supabase.from('bin_stock').select('*, items(name, item_code, unit)').eq('bin_id', parsedBinId);
      if (error) throw error;
      return data.map(d => ({
        ...d,
        item_name: d.items?.name,
        item_code: d.items?.item_code,
        unit: d.items?.unit
      }));
    }),
    adjust: (binId, itemId, delta) => wrap(async () => {
      const parsedBinId = parseId(binId);
      const parsedItemId = parseId(itemId);
      const numericDelta = Number(delta);
      if (!parsedBinId || !parsedItemId || isNaN(numericDelta)) {
        throw new Error('Invalid parameters for adjusting bin stock');
      }
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { data: current } = await supabase.from('bin_stock').select('quantity').eq('bin_id', parsedBinId).eq('item_id', parsedItemId).maybeSingle();
      const newQty = (current?.quantity || 0) + numericDelta;
      if (newQty <= 0) {
        await supabase.from('bin_stock').delete().eq('bin_id', parsedBinId).eq('item_id', parsedItemId);
      } else {
        await supabase.from('bin_stock').upsert({ bin_id: parsedBinId, item_id: parsedItemId, quantity: newQty }, { onConflict: 'bin_id,item_id' });
      }
      return true;
    }),
  },

  // Production (Web)
  production: {
    getAll: (filters) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      const data = await fetchAll(supabase.from('factory_production').select(`
        *,
        issues (issue_id, recipient_name, issue_date)
      `).order('created_at', { ascending: false }));

      // Extract distinct target product item IDs
      const productItemIds = [...new Set((data || []).map(r => r.product_item_id).filter(Boolean))];
      const itemsMap = {};

      if (productItemIds.length > 0) {
        const chunkSize = 500;
        for (let i = 0; i < productItemIds.length; i += chunkSize) {
          const chunk = productItemIds.slice(i, i + chunkSize);
          const { data: itemsChunk, error: iErr } = await supabase
            .from('items')
            .select('id, item_code, name, style_name, purchase_no, order_number, size, color, buyer_name, unit')
            .in('id', chunk);
          if (iErr) throw iErr;
          (itemsChunk || []).forEach(it => {
            itemsMap[it.id] = it;
          });
        }
      }

      return data.map(r => {
        const prodItem = itemsMap[r.product_item_id];
        return {
          ...r,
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
          unit: prodItem?.unit || 'pcs'
        };
      });
    }),
    create: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      const { data: prod, error: pErr } = await supabase.from('factory_production').insert([{
        issue_id: data.issueId,
        product_item_id: data.productItemId,
        product_name: data.productName,
        production_quantity: Number(data.productionQuantity),
        wastage_quantity: Number(data.wastageQuantity),
        balance_quantity: Number(data.productionQuantity),
        consumed_items: JSON.stringify(data.items)
      }]).select().single();
      if (pErr) throw pErr;

      for (const item of data.items) {
        const { data: currItem } = await supabase.from('issue_items').select('consumed_quantity').eq('id', item.issueItemId).single();
        const newConsumed = (currItem?.consumed_quantity || 0) + Number(item.consumedQty);
        await supabase.from('issue_items').update({ consumed_quantity: newConsumed }).eq('id', item.issueItemId);
      }

      const { data: itemRow } = await supabase.from('items').select('current_stock').eq('id', data.productItemId).single();
      const stockBefore = itemRow?.current_stock || 0;
      const stockAfter = stockBefore + Number(data.productionQuantity);
      await supabase.from('items').update({ current_stock: stockAfter }).eq('id', data.productItemId);

      try { await syncTiersToStock(supabase, data.productItemId); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }

      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;

      await supabase.from('stock_transactions').insert([{
        item_id: data.productItemId,
        type: 'IN',
        quantity: Number(data.productionQuantity),
        stock_before: stockBefore,
        stock_after: stockAfter,
        reference: `Production: PRD-${prod.id}`,
        notes: data.remarks || `Produced from Issue #${data.issueId}`,
        created_by: user?.id || null
      }]);

      return prod.id;
    }),
    createBatch: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      const { issueId, producedProducts, items, remarks, createdBy } = data;
      const consumedItemsStr = JSON.stringify(items || []);
      const OneMinuteAgo = new Date(Date.now() - 60000).toISOString();
      let firstProdId = null;

      for (let i = 0; i < (producedProducts || []).length; i++) {
        const p = producedProducts[i];

        const { data: duplicates } = await supabase.from('factory_production')
          .select('id')
          .eq('issue_id', issueId)
          .eq('product_item_id', p.productItemId)
          .eq('production_quantity', p.productionQuantity)
          .gte('created_at', OneMinuteAgo);

        if (duplicates && duplicates.length > 0) {
          if (i === 0) firstProdId = duplicates[0].id;
          continue;
        }

        const { data: prod, error: pErr } = await supabase.from('factory_production').insert([{
          issue_id: issueId,
          product_item_id: p.productItemId,
          product_name: p.productName,
          production_quantity: Number(p.productionQuantity),
          wastage_quantity: Number(p.wastageQuantity),
          balance_quantity: Number(p.productionQuantity),
          consumed_items: i === 0 ? consumedItemsStr : '[]'
        }]).select().single();
        if (pErr) throw pErr;

        if (i === 0) firstProdId = prod.id;

        if (Number(p.productionQuantity) > 0) {
          const { data: itemRow, error: iErr } = await supabase.from('items').select('current_stock').eq('id', p.productItemId).single();
          if (iErr) throw iErr;
          const stockBefore = itemRow?.current_stock || 0;
          const stockAfter = stockBefore + Number(p.productionQuantity);
          await supabase.from('items').update({ current_stock: stockAfter, updated_at: new Date().toISOString() }).eq('id', p.productItemId);

          try { await syncTiersToStock(supabase, p.productItemId); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }

          await supabase.from('stock_transactions').insert([{
            item_id: p.productItemId,
            type: 'IN',
            quantity: Number(p.productionQuantity),
            stock_before: stockBefore,
            stock_after: stockAfter,
            reference: `Production: PRD-${prod.id}`,
            notes: remarks || `Produced from Issue #${issueId}`,
            created_by: createdBy
          }]);
        }
      }

      for (const item of (items || [])) {
        const { data: issueItem, error: fErr } = await supabase.from('issue_items').select('item_id, consumed_quantity, returned_quantity, damage_quantity').eq('id', item.issueItemId).single();
        if (fErr) throw fErr;

        const newConsumed = (issueItem?.consumed_quantity || 0) + Number(item.consumedQty);
        const newWastage = (issueItem?.damage_quantity || 0) + Number(item.wastageQty || 0);
        const newReturned = (issueItem?.returned_quantity || 0) + Number(item.returnQty || 0);

        await supabase.from('issue_items').update({
          consumed_quantity: newConsumed,
          damage_quantity: newWastage,
          returned_quantity: newReturned
        }).eq('id', item.issueItemId);

        const retQty = Number(item.returnQty || 0);
        if (retQty > 0) {
          const { data: rawItem, error: riErr } = await supabase.from('items').select('current_stock').eq('id', issueItem.item_id).single();
          if (riErr) throw riErr;

          const stockBefore = rawItem?.current_stock || 0;
          const stockAfter = stockBefore + retQty;

          await supabase.from('items').update({
            current_stock: stockAfter,
            updated_at: new Date().toISOString()
          }).eq('id', issueItem.item_id);
          try { await syncTiersToStock(supabase, issueItem.item_id); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }

          await supabase.from('stock_transactions').insert([{
            item_id: issueItem.item_id,
            type: 'IN',
            quantity: retQty,
            stock_before: stockBefore,
            stock_after: stockAfter,
            reference: firstProdId ? `Production Return: PRD-${firstProdId}` : `Production Return`,
            notes: firstProdId ? `Returned from Factory under Production Batch PRD-${firstProdId}` : 'Returned from Factory Production',
            created_by: createdBy
          }]);
        }
      }

      return { success: true };
    }),
    delete: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { data: prod } = await supabase.from('factory_production').select('*').eq('id', id).single();
      if (!prod) throw new Error('Production record not found');
      const consumedItems = safeParseJSON(prod.consumed_items, []);

      const { data: itemRow } = await supabase.from('items').select('current_stock').eq('id', prod.product_item_id).single();
      const stockBefore = itemRow?.current_stock || 0;
      const stockAfter = Math.max(0, stockBefore - Number(prod.production_quantity));
      await supabase.from('items').update({ current_stock: stockAfter }).eq('id', prod.product_item_id);

      try { await syncTiersToStock(supabase, prod.product_item_id); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }

      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;

      await supabase.from('stock_transactions').insert([{
        item_id: prod.product_item_id,
        type: 'OUT',
        quantity: Number(prod.production_quantity),
        stock_before: stockBefore,
        stock_after: stockAfter,
        reference: `Production Deleted`,
        notes: `Reversed stock for deleted Production ID: PRD-${id}`,
        created_by: user?.id || null
      }]);

      for (const item of consumedItems) {
        const { data: currItem } = await supabase.from('issue_items').select('consumed_quantity').eq('id', item.issueItemId).single();
        if (currItem) {
          const newConsumed = Math.max(0, (currItem.consumed_quantity || 0) - Number(item.consumedQty));
          await supabase.from('issue_items').update({ consumed_quantity: newConsumed }).eq('id', item.issueItemId);
        }
      }

      await supabase.from('factory_production').delete().eq('id', id);
      return true;
    })
  },

  // Requisitions
  requisitions: {
    getAll: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      let query = supabase.from('requisitions').select(`
        *,
        recipients (name),
        users!requisitions_created_by_fkey (full_name),
        requisition_items (id, item_id, requested_quantity, approved_quantity, issued_quantity, items (name, item_code))
      `).order('created_at', { ascending: false });

      if (filters.status) query = query.eq('status', filters.status);
      if (filters.recipientId) query = query.eq('recipient_id', filters.recipientId);
      if (filters.dateFrom) query = query.gte('requisition_date', dayStartIso(filters.dateFrom));
      if (filters.dateTo) query = query.lte('requisition_date', dayEndIso(filters.dateTo));
      if (filters.search) {
        query = query.or(`requisition_no.ilike.%${filters.search}%,requester_name.ilike.%${filters.search}%,department.ilike.%${filters.search}%`);
      }

      const { data, error } = await query;
      if (error) throw error;
      return data.map(r => ({
        ...r,
        created_by_name: r.users?.full_name,
        recipient_name: r.recipients?.name,
        item_count: (r.requisition_items || []).length,
        total_requested: (r.requisition_items || []).reduce((s, i) => s + (i.requested_quantity || 0), 0),
      }));
    }),

    getById: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { data: req, error } = await supabase.from('requisitions').select(`
        *,
        users!requisitions_created_by_fkey (full_name),
        recipients (name, type)
      `).eq('id', id).single();
      if (error) throw error;
      if (req) {
        const { data: items, error: iErr } = await supabase.from('requisition_items').select(`
          *, items (name, item_code, unit, current_stock, buyer_name, size, color, style_name, purchase_no, order_number)
        `).eq('requisition_id', id);
        if (iErr) throw iErr;
        req.items = items.map(i => ({
          ...i,
          item_name: i.items?.name,
          item_code: i.items?.item_code,
          item_unit: i.items?.unit,
          current_stock: i.items?.current_stock,
          buyer_name: i.items?.buyer_name || '-',
          size: i.items?.size || '-',
          color: i.items?.color || '-',
          style_name: i.items?.style_name || '-',
          purchase_no: i.items?.purchase_no || '-',
          order_number: i.items?.order_number || '-',
        }));
        req.created_by_name = req.users?.full_name;
        req.recipient_name = req.recipients?.name;
      }
      return req;
    }),

    create: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;
      const prefix = data.prefix || (await getSettingValue(supabase, 'requisition_prefix')) || 'REQ';
      const isApprovedRun = approvedRequisitions.has(data);

      if (!isApprovedRun && await getSettingValue(supabase, 'require_requisition_approval') === 'true') {
        const provisionalNo = await nextRequisitionNo(supabase, prefix);
        return await queueApproval(supabase, 'CREATE_REQUISITION', { ...data, requisitionNo: provisionalNo, createdBy: user?.id }, user);
      }

      // A number shown while waiting for approval is provisional; fall back if it was taken
      let requisitionNo = (isApprovedRun && data.requisitionNo) || await nextRequisitionNo(supabase, prefix);
      let req;
      for (let attempt = 0; ; attempt++) {
        const ins = await supabase.from('requisitions').insert([{
          requisition_no: requisitionNo,
          recipient_id: data.recipientId || null,
          requester_name: data.requesterName || null,
          department: data.department || null,
          purpose: data.purpose || null,
          notes: data.notes || null,
          status: 'PENDING',
          requisition_date: data.requisitionDate || new Date().toISOString(),
          created_by: (isApprovedRun && data.createdBy) || user?.id,
        }]).select().single();
        if (!ins.error) { req = ins.data; break; }
        const duplicate = ins.error.code === '23505' || /duplicate|unique/i.test(ins.error.message || '');
        if (!duplicate || attempt >= 4) throw ins.error;
        requisitionNo = await nextRequisitionNo(supabase, prefix);
      }

      const reqItems = data.items.map(item => ({
        requisition_id: req.id,
        item_id: item.itemId,
        requested_quantity: item.quantity,
        approved_quantity: 0,
        issued_quantity: 0,
        notes: item.notes || null,
      }));
      const { error: iErr } = await supabase.from('requisition_items').insert(reqItems);
      if (iErr) throw iErr;
      return { success: true, id: req.id, requisitionNo };
    }),

    approve: (id, notes) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;
      const { error } = await supabase.from('requisitions').update({
        status: 'APPROVED',
        approved_by: user?.fullName || user?.full_name || 'Admin',
        updated_at: new Date().toISOString(),
      }).eq('id', id);
      if (error) throw error;
      return { success: true };
    }),

    reject: (id, notes) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { error } = await supabase.from('requisitions').update({
        status: 'REJECTED', updated_at: new Date().toISOString()
      }).eq('id', id);
      if (error) throw error;
      return { success: true };
    }),

    cancel: (id, notes) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { error } = await supabase.from('requisitions').update({
        status: 'CANCELLED', updated_at: new Date().toISOString()
      }).eq('id', id);
      if (error) throw error;
      return { success: true };
    }),

    fulfill: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const userRaw = sessionStorage.getItem('kadal_user');
      const user = userRaw ? JSON.parse(userRaw) : null;

      const { data: req, error: rErr } = await supabase.from('requisitions').select('*').eq('id', id).single();
      if (rErr) throw rErr;
      if (!['PENDING', 'APPROVED'].includes(req.status)) throw new Error(`Cannot fulfill a requisition with status: ${req.status}`);

      const { data: reqItems, error: iErr } = await supabase.from('requisition_items').select('*, items(current_stock, name)').eq('requisition_id', id);
      if (iErr) throw iErr;
      if (!reqItems || reqItems.length === 0) throw new Error('Requisition has no items');

      const fulfillItems = reqItems.map(item => ({
        ...item,
        fulfillQty: (req.status === 'APPROVED' && item.approved_quantity > 0) ? item.approved_quantity : item.requested_quantity,
      })).filter(i => i.fulfillQty > 0);

      // Validate stock
      for (const item of fulfillItems) {
        if (item.items.current_stock < item.fulfillQty) {
          throw new Error(`Insufficient stock for "${item.items.name}". Available: ${item.items.current_stock}, Requested: ${item.fulfillQty}`);
        }
      }

      // Deduct stock and log transactions
      for (const item of fulfillItems) {
        const { data: freshItem } = await supabase.from('items').select('current_stock').eq('id', item.item_id).single();
        const stockBefore = freshItem?.current_stock || 0;
        const stockAfter = stockBefore - item.fulfillQty;
        await supabase.from('items').update({ current_stock: stockAfter }).eq('id', item.item_id);

        try { await syncTiersToStock(supabase, item.item_id); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }
        await supabase.from('stock_transactions').insert([{
          item_id: item.item_id,
          type: 'OUT',
          quantity: item.fulfillQty,
          stock_before: stockBefore,
          stock_after: stockAfter,
          reference: `Requisition: ${req.requisition_no}`,
          notes: `Fulfilled from requisition`,
          created_by: user?.id || null,
        }]);
        await supabase.from('requisition_items').update({ issued_quantity: item.fulfillQty }).eq('id', item.id);
      }

      const { error: upErr } = await supabase.from('requisitions').update({
        status: 'FULFILLED',
        approved_by: user?.fullName || user?.full_name || 'Store',
        updated_at: new Date().toISOString(),
      }).eq('id', id);
      if (upErr) throw upErr;
      return { success: true };
    }),

    delete: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      await supabase.from('requisition_items').delete().eq('requisition_id', id);
      const { error } = await supabase.from('requisitions').delete().eq('id', id);
      if (error) throw error;
      return true;
    }),

    getNextNumber: () => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { data: prefixSetting } = await supabase.from('settings').select('value').eq('key', 'requisition_prefix').single();
      const prefix = prefixSetting?.value || 'REQ';
      const { data, error } = await supabase.from('requisitions').select('requisition_no').like('requisition_no', `${prefix}-%`).order('requisition_no', { ascending: false });
      if (error) throw error;
      let max = 0;
      (data || []).forEach(r => {
        const parts = r.requisition_no.split('-');
        const num = parseInt(parts[parts.length - 1], 10);
        if (!isNaN(num) && num > max) max = num;
      });
      return `${prefix}-${(max + 1).toString().padStart(4, '0')}`;
    }),

    getFieldSuggestions: (field, query) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const validFields = ['requester_name', 'department', 'purpose'];
      if (!validFields.includes(field)) return [];
      const { data, error } = await supabase.from('requisitions').select(field).ilike(field, `%${query}%`).not(field, 'is', null).limit(20);
      if (error) throw error;
      return [...new Set(data.map(r => r[field]))].sort();
    }),

    exportPdf: (id) => wrap(async () => { throw new Error('PDF export not available in web version'); }),
    exportExcel: (id) => wrap(async () => { throw new Error('Excel export not available in web version'); }),
  },

  // Issues, Production, Returns, Gate Pass (Supabase Cloud support for Web & Subcontract)
  issues: {
    getAll: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      let query = supabase.from('issues').select(`
        *,
        recipients (name, type),
        users!issues_created_by_fkey (full_name),
        issue_items (id, quantity)
      `).order('created_at', { ascending: false });
      if (filters.issueType) query = query.eq('issue_type', filters.issueType);
      if (filters.recipientId) query = query.eq('recipient_id', filters.recipientId);
      if (filters.status) query = query.eq('status', filters.status);
      const data = await fetchAll(query);
      return (data || []).map(r => {
        const rawRemarks = r.remarks;
        const isSub = isSubcontractIssue({ ...r, _raw_remarks: rawRemarks });
        const idSet = new Set();
        if (r.produced_item_ids) {
          try {
            const parsed = typeof r.produced_item_ids === 'string' ? JSON.parse(r.produced_item_ids) : r.produced_item_ids;
            if (Array.isArray(parsed)) parsed.map(Number).filter(Boolean).forEach(id => idSet.add(id));
          } catch (e) {}
        }
        if (rawRemarks) {
          const m = String(rawRemarks).match(/\[PRODUCED_ITEM_IDS:([0-9,\s]+)\]/);
          if (m && m[1]) m[1].split(',').map(s => Number(s.trim())).filter(Boolean).forEach(id => idSet.add(id));
        }
        if (r.produced_item_id) idSet.add(Number(r.produced_item_id));
        const cleanedRem = stripSubcontractTags(String(rawRemarks || '').replace(/\[PRODUCED_ITEM_IDS:[^\]]+\]/g, '').trim());
        return {
          ...r,
          _raw_remarks: rawRemarks,
          is_subcontract: isSub,
          isSubcontract: isSub,
          target_item_ids: [...idSet],
          remarks: cleanedRem,
          created_by_name: r.users?.full_name,
          item_count: (r.issue_items || []).length,
          total_quantity: (r.issue_items || []).reduce((s, i) => s + Number(i.quantity || 0), 0),
        };
      }).filter(r => matchesScope(r.is_subcontract, filters));
    }),
    getById: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return null;
      const { data: iss, error } = await supabase.from('issues').select('*, users!issues_created_by_fkey (full_name)').eq('id', id).single();
      if (error) throw error;
      const { data: items, error: iErr } = await supabase.from('issue_items').select(`
        *, items (name, item_code, unit, current_stock, buyer_name, size, color, style_name, purchase_no, order_number, order_quantity)
      `).eq('issue_id', id);
      if (iErr) throw iErr;
      iss.items = (items || []).map(i => ({
        ...i,
        item_name: i.items?.name,
        item_code: i.items?.item_code,
        item_unit: i.items?.unit,
        current_stock: i.items?.current_stock,
        buyer_name: i.items?.buyer_name || '-',
        size: i.items?.size || '-',
        color: i.items?.color || '-',
        style_no: i.style_no || i.items?.style_name || '-',
        purchase_no: i.purchase_no || i.items?.purchase_no || '-',
        order_number: i.order_number || i.items?.order_number || '-',
        order_quantity: i.items?.order_quantity,
      }));
      iss.created_by_name = iss.users?.full_name;
      const rawRemarks = iss.remarks;
      const idSet = new Set();
      if (iss.produced_item_ids) {
        try {
          const parsed = typeof iss.produced_item_ids === 'string' ? JSON.parse(iss.produced_item_ids) : iss.produced_item_ids;
          if (Array.isArray(parsed)) parsed.map(Number).filter(Boolean).forEach(pid => idSet.add(pid));
        } catch (e) {}
      }
      if (rawRemarks) {
        const m = String(rawRemarks).match(/\[PRODUCED_ITEM_IDS:([0-9,\s]+)\]/);
        if (m && m[1]) m[1].split(',').map(s => Number(s.trim())).filter(Boolean).forEach(pid => idSet.add(pid));
      }
      if (iss.produced_item_id) idSet.add(Number(iss.produced_item_id));
      const prodIds = [...idSet];
      iss.produced_items = [];
      if (prodIds.length > 0) {
        const { data: prodItems } = await supabase.from('items')
          .select('id, name, item_code, style_name, purchase_no, order_number, order_quantity, unit, color, size, buyer_name, current_stock')
          .in('id', prodIds);
        if (prodItems && prodItems.length > 0) {
          iss.produced_items = prodItems;
          iss.produced_item = prodItems[0];
        }
      }
      iss._raw_remarks = rawRemarks;
      iss.is_subcontract = isSubcontractIssue({ ...iss, _raw_remarks: rawRemarks });
      iss.isSubcontract = iss.is_subcontract;
      iss.remarks = stripSubcontractTags(String(rawRemarks || '').replace(/\[PRODUCED_ITEM_IDS:[^\]]+\]/g, '').trim());
      return iss;
    }),
    getNextId: (options = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return options?.subcontract ? 'SC-ISS-0001' : 'ISS-0001';
      const basePrefix = (await getSettingValue(supabase, 'issue_prefix')) || 'ISS';
      const prefix = options?.subcontract ? `SC-${basePrefix}` : basePrefix;
      const { data } = await supabase.from('issues').select('issue_id').like('issue_id', `${prefix}-%`);
      let max = 0;
      (data || []).forEach(r => {
        const parts = (r.issue_id || '').split('-');
        const num = parseInt(parts[parts.length - 1], 10);
        if (!isNaN(num) && num > max) max = num;
      });
      return `${prefix}-${String(max + 1).padStart(4, '0')}`;
    }),
    create: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      if (!data?.recipientId) throw new Error('Recipient is required');
      if (!data?.items || data.items.length === 0) throw new Error('At least one item is required');
      const user = getWebUser();
      const isSub = Boolean(data.isSubcontract || data.is_subcontract);
      const nextIdRes = await webBridge.issues.getNextId({ subcontract: isSub });
      const issueId = nextIdRes?.data || nextIdRes;

      const prodIdsArray = Array.isArray(data.producedItemIds) && data.producedItemIds.length > 0
        ? data.producedItemIds.map(Number).filter(Boolean)
        : (data.producedItemId ? [Number(data.producedItemId)] : []);

      // Enforce single production issue per Target Item
      if (prodIdsArray.length > 0) {
        const allIss = await fetchAll(supabase.from('issues').select('issue_id, recipient_name, produced_item_id, produced_item_ids, remarks'));
        for (const r of (allIss || [])) {
          const existingSet = new Set();
          if (r.produced_item_id) existingSet.add(Number(r.produced_item_id));
          if (r.remarks) {
            const m = String(r.remarks).match(/\[PRODUCED_ITEM_IDS:([0-9,\s]+)\]/);
            if (m && m[1]) m[1].split(',').map(s => Number(s.trim())).filter(Boolean).forEach(pid => existingSet.add(pid));
          }
          const clash = prodIdsArray.find(pid => existingSet.has(pid));
          if (clash) {
            throw new Error(`Target item #${clash} has already been issued for production in Issue ${r.issue_id}. Please use Reissue Items on Issue ${r.issue_id}.`);
          }
        }
      }

      // Validate and deduct stock
      for (const item of data.items) {
        const { data: dbItem } = await supabase.from('items').select('id, name, current_stock').eq('id', item.itemId).single();
        if (!dbItem) throw new Error(`Item not found: ${item.itemId}`);
        if (Number(dbItem.current_stock) < Number(item.quantity)) {
          throw new Error(`Insufficient stock for "${dbItem.name}". Available: ${dbItem.current_stock}`);
        }
      }

      let formattedRemarks = stripSubcontractTags(data.remarks) || '';
      if (prodIdsArray.length > 0) {
        const tag = `[PRODUCED_ITEM_IDS:${prodIdsArray.join(',')}]`;
        formattedRemarks = formattedRemarks ? `${formattedRemarks} ${tag}` : tag;
      }
      if (isSub) formattedRemarks = encodeSubcontractText(formattedRemarks, true) || '';

      const insertObj = {
        issue_id: issueId,
        issue_type: data.issueType || 'FACTORY',
        recipient_id: data.recipientId,
        recipient_name: data.recipientName,
        issue_date: data.issueDate || new Date().toISOString(),
        expected_return_date: data.expectedReturnDate || null,
        remarks: formattedRemarks || null,
        is_returnable: data.isReturnable !== false,
        status: data.isReturnable === false ? 'RETURNED' : 'PENDING',
        created_by: user?.id || null,
        produced_item_id: prodIdsArray[0] || null,
      };
      const { data: iss, error: issErr } = await supabase.from('issues').insert([insertObj]).select().single();
      if (issErr) throw issErr;

      const issueItems = data.items.map(item => ({
        issue_id: iss.id,
        item_id: item.itemId,
        quantity: Number(item.quantity),
        unit: item.unit || 'pcs',
        style_no: item.styleNo || null,
        order_number: item.orderNumber || null,
        purchase_no: item.purchaseNo || null,
        notes: item.notes || null,
      }));
      const { error: iiErr } = await supabase.from('issue_items').insert(issueItems);
      if (iiErr) throw iiErr;

      for (const item of data.items) {
        const { data: fresh } = await supabase.from('items').select('current_stock').eq('id', item.itemId).single();
        const before = Number(fresh?.current_stock) || 0;
        const after = before - Number(item.quantity);
        await supabase.from('items').update({ current_stock: after, updated_at: new Date().toISOString() }).eq('id', item.itemId);
        try { await syncTiersToStock(supabase, item.itemId); } catch (e) {}
        await supabase.from('stock_transactions').insert([{
          item_id: item.itemId,
          type: 'OUT',
          quantity: Number(item.quantity),
          stock_before: before,
          stock_after: after,
          reference: `Issue: ${issueId}`,
          notes: `Issued to ${data.recipientName}`,
          created_by: user?.id || null,
        }]);
      }
      return { success: true, id: iss.id, issueId };
    }),
    addItems: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const user = getWebUser();
      const { data: iss } = await supabase.from('issues').select('*').eq('id', data.issueId).single();
      if (!iss) throw new Error('Issue not found');
      for (const item of (data.items || [])) {
        const { data: fresh } = await supabase.from('items').select('name, current_stock').eq('id', item.itemId).single();
        if (!fresh || Number(fresh.current_stock) < Number(item.quantity)) {
          throw new Error(`Insufficient stock for "${fresh?.name || item.itemId}"`);
        }
      }
      const rows = data.items.map(item => ({
        issue_id: iss.id,
        item_id: item.itemId,
        quantity: Number(item.quantity),
        unit: item.unit || 'pcs',
        style_no: item.styleNo || null,
        order_number: item.orderNumber || null,
        purchase_no: item.purchaseNo || null,
        notes: item.notes || '[REISSUE]',
      }));
      const { error } = await supabase.from('issue_items').insert(rows);
      if (error) throw error;
      for (const item of data.items) {
        const { data: fresh } = await supabase.from('items').select('current_stock').eq('id', item.itemId).single();
        const before = Number(fresh?.current_stock) || 0;
        const after = before - Number(item.quantity);
        await supabase.from('items').update({ current_stock: after, updated_at: new Date().toISOString() }).eq('id', item.itemId);
        try { await syncTiersToStock(supabase, item.itemId); } catch (e) {}
        await supabase.from('stock_transactions').insert([{
          item_id: item.itemId,
          type: 'OUT',
          quantity: Number(item.quantity),
          stock_before: before,
          stock_after: after,
          reference: `Reissue: ${iss.issue_id}`,
          notes: `Reissued to ${iss.recipient_name}`,
          created_by: user?.id || null,
        }]);
      }
      return { success: true };
    }),
    delete: (id) => wrap(async () => {
      const supabase = getSupabase();
      await supabase.from('issue_items').delete().eq('issue_id', id);
      const { error } = await supabase.from('issues').delete().eq('id', id);
      if (error) throw error;
      return { success: true };
    }),
    exportPdf: () => wrap(async () => { throw new Error('Use Print in web version or Desktop app for PDF export'); }),
    exportExcel: () => wrap(async () => { throw new Error('Excel export is available in the Desktop app'); }),
  },

  production: {
    getAll: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data, error } = await supabase.from('factory_production').select(`
        *,
        issues (issue_id, recipient_name, issue_date, remarks)
      `).order('created_at', { ascending: false });
      if (error) throw error;
      const pids = [...new Set((data || []).map(r => r.product_item_id).filter(Boolean))];
      const itemsMap = {};
      if (pids.length > 0) {
        const { data: pItems } = await supabase.from('items').select('id, item_code, name, style_name, purchase_no, order_number, size, color, buyer_name, unit').in('id', pids);
        (pItems || []).forEach(it => { itemsMap[it.id] = it; });
      }
      return (data || []).map(r => {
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
        };
      }).filter(r => matchesScope(r.is_subcontract, filters));
    }),
    createBatch: (payload) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const user = getWebUser();
      const { issueId, producedProducts = [], items = [], remarks } = payload;
      const consumedStr = JSON.stringify(items);
      let firstId = null;
      for (let i = 0; i < producedProducts.length; i++) {
        const p = producedProducts[i];
        const { data: prod, error: pErr } = await supabase.from('factory_production').insert([{
          issue_id: issueId,
          product_item_id: p.productItemId,
          product_name: p.productName,
          production_quantity: Number(p.productionQuantity || 0),
          wastage_quantity: Number(p.wastageQuantity || 0),
          balance_quantity: Number(p.productionQuantity || 0),
          consumed_items: i === 0 ? consumedStr : '[]',
        }]).select().single();
        if (pErr) throw pErr;
        if (i === 0) firstId = prod.id;
        if (Number(p.productionQuantity) > 0) {
          const { data: itRow } = await supabase.from('items').select('current_stock').eq('id', p.productItemId).single();
          const before = Number(itRow?.current_stock) || 0;
          const after = before + Number(p.productionQuantity);
          await supabase.from('items').update({ current_stock: after, updated_at: new Date().toISOString() }).eq('id', p.productItemId);
          await supabase.from('stock_transactions').insert([{
            item_id: p.productItemId,
            type: 'IN',
            quantity: Number(p.productionQuantity),
            stock_before: before,
            stock_after: after,
            reference: `Production: PRD-${prod.id}`,
            notes: remarks || `Produced from Issue #${issueId}`,
            created_by: user?.id || null,
          }]);
        }
      }
      for (const item of items) {
        const { data: ii } = await supabase.from('issue_items').select('item_id, consumed_quantity, returned_quantity, damage_quantity').eq('id', item.issueItemId).single();
        if (!ii) continue;
        await supabase.from('issue_items').update({
          consumed_quantity: Number(ii.consumed_quantity || 0) + Number(item.consumedQty || 0),
          damage_quantity: Number(ii.damage_quantity || 0) + Number(item.wastageQty || 0),
          returned_quantity: Number(ii.returned_quantity || 0) + Number(item.returnQty || 0),
        }).eq('id', item.issueItemId);
        const retQty = Number(item.returnQty || 0);
        if (retQty > 0) {
          const { data: rawIt } = await supabase.from('items').select('current_stock').eq('id', ii.item_id).single();
          const before = Number(rawIt?.current_stock) || 0;
          const after = before + retQty;
          await supabase.from('items').update({ current_stock: after, updated_at: new Date().toISOString() }).eq('id', ii.item_id);
          await supabase.from('stock_transactions').insert([{
            item_id: ii.item_id,
            type: 'IN',
            quantity: retQty,
            stock_before: before,
            stock_after: after,
            reference: `Production Return: PRD-${firstId}`,
            notes: 'Returned raw material from Factory Production',
            created_by: user?.id || null,
          }]);
        }
      }
      return firstId;
    }),
    delete: (id) => wrap(async () => {
      const { error } = await getSupabase().from('factory_production').delete().eq('id', id);
      if (error) throw error;
      return true;
    }),
  },

  returns: desktopOnly('Returns'),

  gatePass: {
    getAll: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data, error } = await supabase.from('gate_passes').select('*, users!gate_passes_created_by_fkey(full_name)').order('created_at', { ascending: false }).limit(500);
      if (error) throw error;
      return (data || []).map(gp => ({
        ...gp,
        is_subcontract: isSubcontractGatePass(gp),
        isSubcontract: isSubcontractGatePass(gp),
        created_by_name: gp.users?.full_name,
      })).filter(gp => matchesScope(gp.is_subcontract, filters));
    }),
    getUsedChallanIds: () => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data } = await supabase.from('gate_passes').select('gate_pass_number, challan_ids');
      const used = new Set();
      (data || []).forEach(row => {
        if (row.gate_pass_number && !row.gate_pass_number.endsWith('-REJ')) {
          try {
            const ids = typeof row.challan_ids === 'string' ? JSON.parse(row.challan_ids) : row.challan_ids;
            if (Array.isArray(ids)) ids.forEach(id => used.add(Number(id)));
          } catch (e) {}
        }
      });
      return [...used];
    }),
    getNextNumber: (options = {}) => wrap(async () => {
      const supabase = getSupabase();
      const prefix = options?.subcontract ? 'SC-GP' : 'GP';
      const d = new Date();
      const dateStr = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const head = `${prefix}-${dateStr}-`;
      if (!supabase) return `${head}0001`;
      const { data } = await supabase.from('gate_passes').select('gate_pass_number').ilike('gate_pass_number', `${head}%`);
      let maxSeq = 0;
      (data || []).forEach(r => {
        const seq = parseInt((r.gate_pass_number || '').slice(head.length), 10);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      });
      return `${head}${String(maxSeq + 1).padStart(4, '0')}`;
    }),
    create: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const user = getWebUser();
      const isSub = Boolean(data?.isSubcontract || data?.is_subcontract);
      const nextRes = await webBridge.gatePass.getNextNumber({ subcontract: isSub });
      const gatePassNumber = nextRes?.data || nextRes;
      const { data: gp, error } = await supabase.from('gate_passes').insert([{
        gate_pass_number: gatePassNumber,
        challan_ids: JSON.stringify(data.challanIds || []),
        poly_bags: Number(data.polyBags) || 0,
        cartons: Number(data.cartons) || 0,
        plastic_bags: Number(data.plasticBags) || 0,
        created_by: user?.id || null,
      }]).select().single();
      if (error) throw error;
      return { success: true, id: gp.id, gatePassNumber };
    }),
    delete: (id) => wrap(async () => {
      const { error } = await getSupabase().from('gate_passes').delete().eq('id', id);
      if (error) throw error;
      return true;
    }),
    exportPdf: () => wrap(async () => { throw new Error('Gate Pass PDF export is available in the Desktop app'); }),
  },

  import: desktopOnly('Excel import'),
  backup: desktopOnly('Backup & Restore'),
  audit: desktopOnly('Audit log'),

  recipients: {
    getAll: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      let query = supabase.from('recipients').select('*').eq('is_active', true).order('name');
      if (filters?.type) query = query.eq('type', filters.type);
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    }),
    create: ({ name, type, contactInfo, address }) => wrap(async () => {
      const { data, error } = await getSupabase().from('recipients')
        .insert([{ name, type, contact_info: contactInfo || null, receiver_address: address || null, is_active: true }]).select().single();
      if (error) throw error;
      return data.id;
    }),
    update: (id, { name, type, contactInfo, address }) => wrap(async () => {
      const { error } = await getSupabase().from('recipients')
        .update({ name, type, contact_info: contactInfo || null, receiver_address: address || null }).eq('id', id);
      if (error) throw error;
      return true;
    }),
    delete: (id) => wrap(async () => {
      const { error } = await getSupabase().from('recipients').update({ is_active: false }).eq('id', id);
      if (error) throw error;
      return true;
    }),
  },

  system: {
    getVersion: () => wrap(async () => `${(typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_APP_VERSION) || 'unknown'}-web`),
    clearData: () => wrap(async () => { throw new Error('Not available in web version'); }),
  },

  // Approvals
  approvals: {
    getAll: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];

      let rows = [];
      if (filters?.status === 'PENDING') {
        let query = supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').eq('status', 'PENDING').order('created_at', { ascending: false });
        if (filters?.requestedBy) query = query.eq('requested_by', filters.requestedBy);
        const { data, error } = await query;
        if (error) throw error;
        rows = data || [];
      } else {
        const pageSize = 1000;
        let page = 0;
        while (rows.length < 3000) {
          let query = supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').order('created_at', { ascending: false }).range(page * pageSize, (page + 1) * pageSize - 1);
          if (filters?.status) query = query.eq('status', filters.status);
          if (filters?.requestedBy) query = query.eq('requested_by', filters.requestedBy);
          const { data, error } = await query;
          if (error) throw error;
          if (!data || data.length === 0) break;
          rows = rows.concat(data);
          if (data.length < pageSize) break;
          page++;
        }
      }

      const usersMap = {};
      const fallbackApproverMap = {};
      try {
        const { data: users } = await supabase.from('users').select('id, full_name, username, roles(name)');
        (users || []).forEach(u => {
          usersMap[u.id] = { full_name: u.full_name || u.username, role_name: u.roles?.name || null };
        });

        const legacyApproved = rows.filter(r => {
          if (r.status === 'PENDING' || r.approved_by || r.approved_by_name) return false;
          let d = r.data;
          try { if (typeof d === 'string') d = JSON.parse(d); } catch (e) { d = null; }
          return !d?._approvalMeta?.decidedByName && !d?._approvalMeta?.decidedById;
        });

        if (legacyApproved.length > 0) {
          const directIds = legacyApproved.slice(0, 500).map(r => String(r.id));
          const { data: directLogs } = await supabase
            .from('audit_logs')
            .select('entity_id, user_id')
            .eq('entity_type', 'approval')
            .in('entity_id', directIds);
          (directLogs || []).forEach(l => {
            const aid = Number(l.entity_id);
            if (aid && l.user_id && usersMap[l.user_id]) {
              fallbackApproverMap[aid] = { userId: l.user_id, userName: usersMap[l.user_id].full_name };
            }
          });
        }
      } catch (e) {}

      return rows.map(a => {
        let parsedData = a.data;
        try { if (typeof a.data === 'string') parsedData = JSON.parse(a.data); } catch (e) { }
        const meta = (parsedData && typeof parsedData === 'object' ? parsedData._approvalMeta : null) || {};
        const approvedById = a.approved_by || meta.decidedById || fallbackApproverMap[a.id]?.userId || null;
        const approverName = a.approved_by_name || meta.decidedByName || (approvedById && usersMap[approvedById]?.full_name) || fallbackApproverMap[a.id]?.userName || null;
        const approverRole = meta.decidedByRole || (approvedById && usersMap[approvedById]?.role_name) || null;
        const decidedAt = a.decided_at || meta.decidedAt || (a.status !== 'PENDING' ? (a.updated_at || a.created_at) : null);
        return {
          ...a,
          requester_name: a.users?.full_name || (a.requested_by && usersMap[a.requested_by]?.full_name) || meta.requestedByName || parsedData?.requesterName || 'Unknown',
          approved_by: approvedById,
          approver_name: approverName,
          approver_role: approverRole,
          decided_at: decidedAt,
          inventory_verified_by: meta.inventoryProcessedByName || null,
          data: parsedData,
          entityId: a.entity_id || null,
          entityNumber: a.entity_number || null
        };
      });
    }),
    getById: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { data, error } = await supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').eq('id', id).single();
      if (error) throw error;
      let parsedData = data.data;
      try { if (typeof data.data === 'string') parsedData = JSON.parse(data.data); } catch (e) { }
      const meta = (parsedData && typeof parsedData === 'object' ? parsedData._approvalMeta : null) || {};
      let approverName = data.approved_by_name || meta.decidedByName || null;
      const approvedById = data.approved_by || meta.decidedById || null;
      if (!approverName && approvedById) {
        const { data: u } = await supabase.from('users').select('full_name, username').eq('id', approvedById).maybeSingle();
        if (u) approverName = u.full_name || u.username;
      }
      return {
        ...data,
        requester_name: data.users?.full_name || meta.requestedByName || parsedData?.requesterName || 'Unknown',
        approved_by: approvedById,
        approver_name: approverName,
        approver_role: meta.decidedByRole || null,
        decided_at: data.decided_at || meta.decidedAt || (data.status !== 'PENDING' ? (data.updated_at || data.created_at) : null),
        inventory_verified_by: meta.inventoryProcessedByName || null,
        data: parsedData,
        entityId: data.entity_id || null,
        entityNumber: data.entity_number || null
      };
    }),
    approve: (id, notes) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { data: req, error: fErr } = await supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').eq('id', id).single();
      if (fErr) throw fErr;
      if (req.status !== 'PENDING') throw new Error('Request already processed');
      const payload = typeof req.data === 'string' ? JSON.parse(req.data) : req.data;
      const unwrap = (res) => {
        if (res && res.success === false) throw new Error(res.error || 'Approval action failed');
        return res && res.data !== undefined ? res.data : res;
      };
      let result;
      // Execute the request first; it is only marked APPROVED once the work has really been done.
      switch (req.type) {
        case 'CREATE_PI': {
          if (!isAdminUser(getWebUser())) {
            throw new Error('Only Admin or Super Admin can approve Proforma Invoice requests.');
          }
          approvedPis.add(payload);
          result = unwrap(await webBridge.finance.create(payload));
          break;
        }
        case 'UPDATE_PI': {
          if (!isAdminUser(getWebUser())) {
            throw new Error('Only Admin or Super Admin can approve Proforma Invoice edit requests.');
          }
          const targetPiId = payload.piId || payload.id;
          if (!targetPiId) throw new Error('Target Proforma Invoice ID missing in approval request');
          approvedPiUpdates.add(payload);
          result = unwrap(await webBridge.finance.update(targetPiId, payload));
          break;
        }
        case 'CREATE_CHALLAN':
          result = await createChallanWithPolicy(payload, { skipApproval: true });
          break;
        case 'STOCK_MOVEMENT': {
          approvedMovements.add(payload);
          result = unwrap(await webBridge.stock.addMovement(payload));
          break;
        }
        case 'CREATE_ITEM':
          result = await createItemWithPolicy(payload, { skipApproval: true });
          result = typeof result === 'object' ? result : { id: result };
          break;
        case 'PENDING_ITEM': {
          // Inventory has filled in the opening stock: forward to Admin preserving original Merchandiser requester
          const user = getWebUser();
          result = await queueApproval(supabase, 'CREATE_ITEM', payload, user, {
            requestedBy: req.requested_by,
            requestedByName: req.users?.full_name || payload?._approvalMeta?.requestedByName || null,
            extraMeta: {
              inventoryProcessedById: user?.id || null,
              inventoryProcessedByName: user?.fullName || user?.full_name || user?.username || null,
              inventoryProcessedAt: new Date().toISOString(),
            },
          });
          break;
        }
        case 'UPDATE_ITEM':
          if (!isAdminUser(getWebUser())) {
            throw new Error('Only Admin or Super Admin can approve Item edit requests.');
          }
          await updateItemWithPolicy(payload.id, payload.data, { skipApproval: true });
          result = { id: payload.id };
          break;
        case 'CREATE_REQUISITION': {
          approvedRequisitions.add(payload);
          result = unwrap(await webBridge.requisitions.create(payload));
          break;
        }
        default:
          throw new Error(`"${req.type}" requests must be approved in the KADAL desktop app.`);
      }
      const actingUser = getWebUser();
      const decidedAt = new Date().toISOString();
      const entityId = result?.id || null;
      const entityNumber = result?.challanNumber || result?.piNumber || result?.requisitionNo || null;
      const updatedPayload = (payload && typeof payload === 'object') ? {
        ...payload,
        _approvalMeta: {
          ...(payload._approvalMeta || {}),
          decidedById: actingUser?.id || null,
          decidedByName: actingUser?.fullName || actingUser?.full_name || actingUser?.username || null,
          decidedByRole: actingUser?.roleName || actingUser?.role_name || null,
          decision: 'APPROVED',
          decidedAt,
        },
      } : payload;

      await supabase.from('approvals').update({
        status: 'APPROVED',
        notes: notes || null,
        data: JSON.stringify(updatedPayload),
        entity_id: entityId,
        entity_number: entityNumber,
        updated_at: decidedAt
      }).eq('id', id).eq('status', 'PENDING');

      try {
        await supabase.from('audit_logs').insert([{
          user_id: actingUser?.id || null,
          action: 'APPROVE_REQUEST',
          entity_type: 'approval',
          entity_id: String(id),
          new_value: JSON.stringify({
            requestId: id,
            type: req.type,
            status: 'APPROVED',
            requestedBy: req.requested_by,
            requesterName: req.users?.full_name || payload?._approvalMeta?.requestedByName || null,
            approvedBy: actingUser?.id || null,
            approverName: actingUser?.fullName || actingUser?.full_name || actingUser?.username || null,
            entityId,
            entityNumber,
            notes: notes || null,
            decidedAt,
          }),
        }]);
      } catch (e) {}

      return { success: true, result };
    }),
    reject: (id, notes) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      const { data: req } = await supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').eq('id', id).maybeSingle();
      if (!req) throw new Error('Approval request not found');
      if (req.status !== 'PENDING') throw new Error('Request already processed');
      if ((req?.type === 'CREATE_PI' || req?.type === 'UPDATE_PI' || req?.type === 'UPDATE_ITEM') && !isAdminUser(getWebUser())) {
        throw new Error('Only Admin or Super Admin can reject this request.');
      }
      const actingUser = getWebUser();
      const decidedAt = new Date().toISOString();
      let payload = req.data;
      try { if (typeof payload === 'string') payload = JSON.parse(payload); } catch (e) { payload = {}; }
      const updatedPayload = (payload && typeof payload === 'object') ? {
        ...payload,
        _approvalMeta: {
          ...(payload._approvalMeta || {}),
          decidedById: actingUser?.id || null,
          decidedByName: actingUser?.fullName || actingUser?.full_name || actingUser?.username || null,
          decidedByRole: actingUser?.roleName || actingUser?.role_name || null,
          decision: 'REJECTED',
          decidedAt,
        },
      } : payload;

      const { error } = await supabase.from('approvals').update({
        status: 'REJECTED',
        notes: notes || null,
        data: JSON.stringify(updatedPayload),
        updated_at: decidedAt
      }).eq('id', id);
      if (error) throw error;

      try {
        await supabase.from('audit_logs').insert([{
          user_id: actingUser?.id || null,
          action: 'REJECT_REQUEST',
          entity_type: 'approval',
          entity_id: String(id),
          new_value: JSON.stringify({
            requestId: id,
            type: req.type,
            status: 'REJECTED',
            requestedBy: req.requested_by,
            requesterName: req.users?.full_name || payload?._approvalMeta?.requestedByName || null,
            rejectedBy: actingUser?.id || null,
            rejectedByName: actingUser?.fullName || actingUser?.full_name || actingUser?.username || null,
            notes: notes || null,
            decidedAt,
          }),
        }]);
      } catch (e) {}

      return { success: true };
    }),
    updateData: (id, data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');
      let finalData = data;
      if (finalData && typeof finalData === 'object' && !finalData._approvalMeta) {
        try {
          const { data: existing } = await supabase.from('approvals').select('data').eq('id', id).maybeSingle();
          const parsed = typeof existing?.data === 'string' ? JSON.parse(existing.data) : existing?.data;
          if (parsed?._approvalMeta) finalData = { ...finalData, _approvalMeta: parsed._approvalMeta };
        } catch (e) {}
      }
      const { error } = await supabase.from('approvals').update({
        data: JSON.stringify(finalData),
        updated_at: new Date().toISOString()
      }).eq('id', id);
      if (error) throw error;
      return true;
    })
  },

  // Finance (Proforma Invoices)
  finance: {
    getAll: (filters = {}) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      let query = supabase.from('proforma_invoices').select(`
        *,
        users!proforma_invoices_created_by_fkey (full_name),
        recipients (name, receiver_address),
        proforma_invoice_items (*)
      `).order('pi_date', { ascending: false }).limit(500);

      if (filters.status) query = query.eq('status', filters.status);
      if (filters.recipientId) query = query.eq('recipient_id', filters.recipientId);
      if (filters.dateFrom) query = query.gte('pi_date', dayStartIso(filters.dateFrom));
      if (filters.dateTo) query = query.lte('pi_date', dayEndIso(filters.dateTo));

      const { data, error } = await query;
      if (error) throw error;

      const normalizePiItem = (it, idx) => {
        const slNo = it.sl_no !== undefined ? it.sl_no : (it.slNo !== undefined ? it.slNo : idx + 1);
        const desc = stripColorFromDescription(it.item_description || it.itemDescription || it.item_name || it.name || '');
        const { poStyle, purchaseNo: itPurch, combined } = formatBridgePoStyle(it);
        const qty = Number(it.quantity || 0);
        const unit = (it.unit || 'PCS').toUpperCase();
        const unitPrice = Number(it.unit_price !== undefined ? it.unit_price : (it.unitPrice !== undefined ? it.unitPrice : 0));
        const totalAmount = Number(it.total_amount !== undefined ? it.total_amount : (it.totalAmount !== undefined ? it.totalAmount : (qty * unitPrice).toFixed(2)));
        return {
          ...it,
          slNo,
          sl_no: slNo,
          challanId: it.challan_id || it.challanId || null,
          challan_id: it.challan_id || it.challanId || null,
          itemId: it.item_id || it.itemId || null,
          item_id: it.item_id || it.itemId || null,
          itemDescription: desc,
          item_description: desc,
          purchaseNo: itPurch,
          purchase_no: itPurch,
          poStyleNo: poStyle,
          po_style_no: combined,
          quantity: qty,
          unit,
          unitPrice,
          unit_price: unitPrice,
          totalAmount,
          total_amount: totalAmount,
        };
      };

      let result = (data || []).map(pi => {
        const rawNotes = pi.notes;
        const isSub = isSubcontractPi({ ...pi, _raw_notes: rawNotes });
        const cleanNotes = stripSubcontractTags(rawNotes);
        const items = (pi.proforma_invoice_items || []).map((it, idx) => normalizePiItem(it, idx));
        let piPurchase = pi.purchase_no || pi.purchaseNo || '';
        if (!piPurchase && cleanNotes) {
          const match = cleanNotes.match(/Purchase(?:\s*No)?\s*[:=]\s*([^\n;|]+)/i);
          if (match) piPurchase = match[1].trim();
        }
        if (!piPurchase && items.length > 0) {
          const itPurch = items.find(it => it.purchaseNo || it.purchase_no);
          if (itPurch) piPurchase = itPurch.purchaseNo || itPurch.purchase_no;
        }
        const totalOrdered = Number(pi.total_quantity) || items.reduce((s, it) => s + (Number(it.quantity) || 0), 0);
        return {
          ...pi,
          _raw_notes: rawNotes,
          is_subcontract: isSub,
          isSubcontract: isSub,
          notes: cleanNotes,
          created_by_name: pi.users?.full_name,
          purchaseNo: piPurchase,
          purchase_no: piPurchase,
          items,
          item_count: items.length,
          total_quantity: totalOrdered,
          fulfillment_pct: pi.bill_number ? 100 : (pi.fulfillment_pct || 0),
          is_100_percent_received: pi.bill_number ? true : (pi.is_100_percent_received || false),
          can_transfer_to_bill: pi.status !== 'BILLED' && (pi.is_100_percent_received || false)
        };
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
    }),

    getById: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return null;
      const { data, error } = await supabase.from('proforma_invoices').select(`
        *,
        users!proforma_invoices_created_by_fkey (full_name),
        recipients (name, receiver_address),
        proforma_invoice_items (*)
      `).eq('id', id).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      data.created_by_name = data.users?.full_name;
      data.items = (data.proforma_invoice_items || []).sort((a, b) => a.sl_no - b.sl_no).map((it, idx) => {
        const slNo = it.sl_no !== undefined ? it.sl_no : (it.slNo !== undefined ? it.slNo : idx + 1);
        const desc = stripColorFromDescription(it.item_description || it.itemDescription || it.item_name || it.name || '');
        const { poStyle, purchaseNo: itPurch, combined } = formatBridgePoStyle(it);
        const qty = Number(it.quantity || 0);
        const unit = (it.unit || 'PCS').toUpperCase();
        const unitPrice = Number(it.unit_price !== undefined ? it.unit_price : (it.unitPrice !== undefined ? it.unitPrice : 0));
        const totalAmount = Number(it.total_amount !== undefined ? it.total_amount : (it.totalAmount !== undefined ? it.totalAmount : (qty * unitPrice).toFixed(2)));
        return {
          ...it,
          slNo, sl_no: slNo,
          itemDescription: desc, item_description: desc,
          purchaseNo: itPurch, purchase_no: itPurch,
          poStyleNo: poStyle, po_style_no: combined,
          quantity: qty, unit, unitPrice, unit_price: unitPrice,
          totalAmount, total_amount: totalAmount
        };
      });
      return data;
    }),

    getByNumber: (piNumber) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return null;
      const { data, error } = await supabase.from('proforma_invoices').select(`
        *,
        users!proforma_invoices_created_by_fkey (full_name),
        proforma_invoice_items (*)
      `).eq('pi_number', piNumber).maybeSingle();
      if (error) throw error;
      if (!data) return null;
      data.items = (data.proforma_invoice_items || []).sort((a, b) => a.sl_no - b.sl_no).map((it, idx) => {
        const slNo = it.sl_no !== undefined ? it.sl_no : (it.slNo !== undefined ? it.slNo : idx + 1);
        const desc = stripColorFromDescription(it.item_description || it.itemDescription || it.item_name || it.name || '');
        const { poStyle, purchaseNo: itPurch, combined } = formatBridgePoStyle(it);
        const qty = Number(it.quantity || 0);
        const unit = (it.unit || 'PCS').toUpperCase();
        const unitPrice = Number(it.unit_price !== undefined ? it.unit_price : (it.unitPrice !== undefined ? it.unitPrice : 0));
        const totalAmount = Number(it.total_amount !== undefined ? it.total_amount : (it.totalAmount !== undefined ? it.totalAmount : (qty * unitPrice).toFixed(2)));
        return {
          ...it,
          slNo, sl_no: slNo,
          itemDescription: desc, item_description: desc,
          purchaseNo: itPurch, purchase_no: itPurch,
          poStyleNo: poStyle, po_style_no: combined,
          quantity: qty, unit, unitPrice, unit_price: unitPrice,
          totalAmount, total_amount: totalAmount
        };
      });
      return data;
    }),

    create: (data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Database not connected');
      const currentUser = getWebUser();
      if (!currentUser?.id) throw new Error('Session expired or user not found. Please log in again.');

      let finalNotes = stripSubcontractTags(data.notes) || '';
      const pNum = (data.purchaseNumber || data.purchaseNo || '').trim();
      if (pNum && !finalNotes.toLowerCase().includes('purchase no')) {
        finalNotes = finalNotes ? `${finalNotes} | Purchase No: ${pNum}` : `Purchase No: ${pNum}`;
      }
      const isSub = Boolean(data.isSubcontract || data.is_subcontract || /^SC\//i.test(data.piNumber || ''));
      finalNotes = encodeSubcontractText(finalNotes, isSub) || '';

      const isAdmin = isAdminUser(currentUser);
      const isApprovedExecution = approvedPis.has(data);
      if (!isAdmin && !isApprovedExecution) {
        let piNumber = data.piNumber;
        if (!piNumber || !piNumber.trim()) {
          const next = await webBridge.finance.getNextNumber(data.applicantName, { subcontract: isSub });
          piNumber = next?.data || next;
        }
        const approvalData = {
          ...data,
          piNumber,
          createdBy: currentUser.id || null,
          requesterName: currentUser.fullName || currentUser.full_name || currentUser.username || 'User'
        };
        const queued = await queueApproval(supabase, 'CREATE_PI', approvalData, currentUser);
        return { ...queued, piNumber };
      }

      const { data: inserted, error: piErr } = await supabase.from('proforma_invoices').insert([{
        pi_number: data.piNumber,
        bill_number: data.billNumber || null,
        pi_date: data.piDate || new Date().toISOString(),
        bill_date: data.billDate || null,
        recipient_id: data.recipientId || null,
        applicant_name: data.applicantName,
        applicant_address: data.applicantAddress || null,
        beneficiary_name: data.beneficiaryName || 'K.A. DESIGN ACCESSORIES LTD.',
        beneficiary_address: data.beneficiaryAddress || '356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH',
        beneficiary_bin: data.beneficiaryBin || '009212306-1201',
        bank_details: data.bankDetails || null,
        buyer: data.buyer || null,
        challan_ids: data.challanIds || [],
        challan_numbers: data.challanNumbers || null,
        currency: data.currency || 'USD',
        currency_symbol: data.currencySymbol || '$',
        total_quantity: Number(data.totalQuantity) || 0,
        total_amount: Number(data.totalAmount) || 0,
        amount_in_words: data.amountInWords || null,
        net_weight: data.netWeight || '250 KGS',
        gross_weight: data.grossWeight || '260 KGS',
        terms_conditions: data.termsConditions || 'CASH ON DELIVERY.',
        prepared_by: data.preparedBy || null,
        authorized_by: data.authorizedBy || null,
        accepted_by: data.acceptedBy || null,
        status: data.status || 'ACTIVE',
        notes: finalNotes || null,
        created_by: data.createdBy || data.created_by || currentUser.id || null
      }]).select().single();

      if (piErr) throw piErr;

      if (data.items && data.items.length > 0) {
        const itemRows = data.items.map((it, idx) => {
          const desc = it.itemDescription || it.item_description || it.item_name || it.name || '';
          const { combined } = formatBridgePoStyle(it);
          const rate = Number(it.unitPrice !== undefined ? it.unitPrice : it.unit_price) || 0;
          const lineTotal = Number(it.totalAmount !== undefined ? it.totalAmount : (it.total_amount !== undefined ? it.total_amount : 0));
          return {
            pi_id: inserted.id,
            sl_no: it.slNo || it.sl_no || idx + 1,
            challan_id: it.challanId || it.challan_id || null,
            item_id: it.itemId || it.item_id || null,
            item_description: desc,
            po_style_no: combined,
            quantity: Number(it.quantity) || 0,
            unit: (it.unit || 'PCS').toUpperCase(),
            unit_price: rate,
            total_amount: lineTotal,
            notes: it.notes || null
          };
        });
        const { error: itemsErr } = await supabase.from('proforma_invoice_items').insert(itemRows);
        if (itemsErr) throw itemsErr;
      }

      return { id: inserted.id, piNumber: data.piNumber };
    }),

    update: (id, data) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Database not connected');
      const currentUser = getWebUser();
      if (!currentUser?.id) throw new Error('Session expired or user not found. Please log in again.');

      const oldRes = await webBridge.finance.getById(id);
      const old = oldRes?.success ? oldRes.data : oldRes;
      if (!old) throw new Error('Proforma Invoice not found');

      const isApprovedExecution = approvedPiUpdates.has(data);
      const targetInput = (isApprovedExecution && data.isMetaOnlyEdit && data.updateFields)
        ? { ...data.updateFields }
        : { ...data };

      // Full content edits (line items) are not allowed once a PI is billed
      if (Array.isArray(targetInput.items) && (old.status === 'BILLED' || old.bill_number)) {
        throw new Error('This Proforma Invoice is already transferred to a Commercial Bill and cannot be edited.');
      }

      if (targetInput.piNumber !== undefined) {
        const newNum = String(targetInput.piNumber || '').trim();
        if (!newNum) throw new Error('Proforma Invoice Number cannot be empty');
        if (newNum !== old.pi_number) {
          const { data: clash } = await supabase
            .from('proforma_invoices')
            .select('id')
            .eq('pi_number', newNum)
            .neq('id', id)
            .maybeSingle();
          if (clash) {
            throw new Error(`PI Number "${newNum}" is already used by another Proforma Invoice`);
          }
        }
        targetInput.piNumber = newNum;
      }

      if (targetInput.billNumber !== undefined) {
        const newBillNum = String(targetInput.billNumber || '').trim();
        if (!newBillNum) throw new Error('Commercial Bill Number cannot be empty');
        targetInput.billNumber = newBillNum;
      }

      if (!isAdminUser(currentUser) && !isApprovedExecution) {
        const isMetaOnlyEdit = !Array.isArray(targetInput.items);
        const approvalPayload = {
          piId: id,
          oldPiNumber: old.pi_number,
          oldBillNumber: old.bill_number || null,
          isBilled: Boolean(old.status === 'BILLED' || old.bill_number),
          isMetaOnlyEdit,
          updateFields: isMetaOnlyEdit ? targetInput : undefined,
          piNumber: targetInput.piNumber !== undefined ? targetInput.piNumber : old.pi_number,
          billNumber: targetInput.billNumber !== undefined ? targetInput.billNumber : (old.bill_number || undefined),
          piDate: targetInput.piDate !== undefined ? targetInput.piDate : old.pi_date,
          billDate: targetInput.billDate !== undefined ? targetInput.billDate : (old.bill_date || undefined),
          recipientId: targetInput.recipientId !== undefined ? targetInput.recipientId : old.recipient_id,
          applicantName: targetInput.applicantName !== undefined ? targetInput.applicantName : old.applicant_name,
          applicantAddress: targetInput.applicantAddress !== undefined ? targetInput.applicantAddress : old.applicant_address,
          beneficiaryName: targetInput.beneficiaryName !== undefined ? targetInput.beneficiaryName : old.beneficiary_name,
          beneficiaryAddress: targetInput.beneficiaryAddress !== undefined ? targetInput.beneficiaryAddress : old.beneficiary_address,
          beneficiaryBin: targetInput.beneficiaryBin !== undefined ? targetInput.beneficiaryBin : old.beneficiary_bin,
          bankDetails: targetInput.bankDetails !== undefined ? targetInput.bankDetails : old.bank_details,
          buyer: targetInput.buyer !== undefined ? targetInput.buyer : old.buyer,
          purchaseNumber: targetInput.purchaseNumber !== undefined ? targetInput.purchaseNumber : (targetInput.purchaseNo !== undefined ? targetInput.purchaseNo : (old.purchase_no || '')),
          purchaseNo: targetInput.purchaseNo !== undefined ? targetInput.purchaseNo : (targetInput.purchaseNumber !== undefined ? targetInput.purchaseNumber : (old.purchase_no || '')),
          currency: targetInput.currency !== undefined ? targetInput.currency : (old.currency || 'USD'),
          currencySymbol: targetInput.currencySymbol !== undefined ? targetInput.currencySymbol : (old.currency_symbol || '$'),
          totalQuantity: targetInput.totalQuantity !== undefined ? Number(targetInput.totalQuantity) : Number(old.total_quantity || 0),
          totalAmount: targetInput.totalAmount !== undefined ? Number(targetInput.totalAmount) : Number(old.total_amount || 0),
          amountInWords: targetInput.amountInWords !== undefined ? targetInput.amountInWords : (old.amount_in_words || ''),
          netWeight: targetInput.netWeight !== undefined ? targetInput.netWeight : (old.net_weight || ''),
          grossWeight: targetInput.grossWeight !== undefined ? targetInput.grossWeight : (old.gross_weight || ''),
          termsConditions: targetInput.termsConditions !== undefined ? targetInput.termsConditions : (old.terms_conditions || ''),
          notes: targetInput.notes !== undefined ? targetInput.notes : (old.notes || null),
          items: Array.isArray(targetInput.items) ? targetInput.items : (old.items || []),
          requesterName: currentUser.fullName || currentUser.full_name || currentUser.username || 'User',
        };

        const queued = await queueApproval(supabase, 'UPDATE_PI', approvalPayload, currentUser);
        return {
          ...queued,
          piNumber: approvalPayload.piNumber
        };
      }

      const updateData = {};
      if (targetInput.piNumber !== undefined) updateData.pi_number = targetInput.piNumber;
      if (targetInput.billNumber !== undefined) updateData.bill_number = targetInput.billNumber;
      if (targetInput.piDate !== undefined) updateData.pi_date = targetInput.piDate;
      if (targetInput.billDate !== undefined) updateData.bill_date = targetInput.billDate;
      if (targetInput.recipientId !== undefined) updateData.recipient_id = targetInput.recipientId;
      if (targetInput.applicantName !== undefined) updateData.applicant_name = targetInput.applicantName;
      if (targetInput.applicantAddress !== undefined) updateData.applicant_address = targetInput.applicantAddress;
      if (targetInput.beneficiaryName !== undefined) updateData.beneficiary_name = targetInput.beneficiaryName;
      if (targetInput.beneficiaryAddress !== undefined) updateData.beneficiary_address = targetInput.beneficiaryAddress;
      if (targetInput.beneficiaryBin !== undefined) updateData.beneficiary_bin = targetInput.beneficiaryBin;
      if (targetInput.bankDetails !== undefined) updateData.bank_details = targetInput.bankDetails;
      if (targetInput.buyer !== undefined) updateData.buyer = targetInput.buyer;
      if (targetInput.currency !== undefined) updateData.currency = targetInput.currency;
      if (targetInput.currencySymbol !== undefined) updateData.currency_symbol = targetInput.currencySymbol;
      if (targetInput.netWeight !== undefined) updateData.net_weight = targetInput.netWeight;
      if (targetInput.grossWeight !== undefined) updateData.gross_weight = targetInput.grossWeight;
      if (targetInput.termsConditions !== undefined) updateData.terms_conditions = targetInput.termsConditions;
      if (targetInput.status !== undefined) updateData.status = targetInput.status;
      if (targetInput.notes !== undefined) updateData.notes = targetInput.notes;
      if (targetInput.challanNumbers !== undefined) updateData.challan_numbers = targetInput.challanNumbers;
      if (targetInput.totalAmount !== undefined) updateData.total_amount = Number(targetInput.totalAmount);
      if (targetInput.totalQuantity !== undefined) updateData.total_quantity = Number(targetInput.totalQuantity);
      if (targetInput.amountInWords !== undefined) updateData.amount_in_words = targetInput.amountInWords;
      updateData.updated_at = new Date().toISOString();

      const { error } = await supabase.from('proforma_invoices').update(updateData).eq('id', id);
      if (error) throw error;

      if (Array.isArray(targetInput.items)) {
        const { data: existingRows, error: exErr } = await supabase
          .from('proforma_invoice_items').select('id').eq('pi_id', id);
        if (exErr) throw exErr;
        const existingIds = new Set((existingRows || []).map(r => String(r.id)));
        const keptIds = new Set();
        const newRows = [];

        for (const [idx, it] of targetInput.items.entries()) {
          const desc = it.itemDescription || it.item_description || it.item_name || it.name || '';
          const { combined } = formatBridgePoStyle(it);
          const rate = Number(it.unitPrice !== undefined ? it.unitPrice : it.unit_price) || 0;
          const lineTotal = Number(it.totalAmount !== undefined ? it.totalAmount : (it.total_amount !== undefined ? it.total_amount : (Number(it.quantity || 0) * rate).toFixed(2)));
          const row = {
            sl_no: it.slNo || it.sl_no || idx + 1,
            challan_id: it.challanId || it.challan_id || null,
            item_id: it.itemId || it.item_id || null,
            item_description: desc,
            po_style_no: combined,
            quantity: Number(it.quantity) || 0,
            unit: (it.unit || 'PCS').toUpperCase(),
            unit_price: rate,
            total_amount: lineTotal,
            notes: it.notes || null
          };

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
          await supabase.from('challan_items').update({ pi_item_id: null }).in('pi_item_id', removedIds);
          const { error: delErr } = await supabase.from('proforma_invoice_items').delete().in('id', removedIds);
          if (delErr) throw delErr;
        }
        if (newRows.length > 0) {
          const { error: insErr } = await supabase.from('proforma_invoice_items').insert(newRows);
          if (insErr) throw insErr;
        }
      }

      return { success: true, id, piNumber: targetInput.piNumber || old.pi_number };
    }),

    delete: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Database not connected');

      // Fetch PI details first
      const { data: pi } = await supabase
        .from('proforma_invoices')
        .select('*, proforma_invoice_items(*)')
        .eq('id', id)
        .maybeSingle();

      const itemIds = (pi?.proforma_invoice_items || []).map(i => i.id);

      // Unlink challans
      await supabase.from('challans').update({ pi_id: null }).eq('pi_id', id);
      if (itemIds.length > 0) {
        await supabase.from('challan_items').update({ pi_item_id: null }).in('pi_item_id', itemIds);
      }
      // Delete child items
      await supabase.from('proforma_invoice_items').delete().eq('pi_id', id);
      // Delete PI
      const { error } = await supabase.from('proforma_invoices').delete().eq('id', id);
      if (error) throw error;

      // Restore sequence if needed
      if (pi?.pi_number) {
        const parts = pi.pi_number.split('/');
        if (parts.length >= 4) {
          const prefix = parts[0];
          const year = parts[2];
          const deletedSeq = parseInt(parts[3], 10);
          const pattern = `${prefix}/KADAL/${year}/%`;
          const seqKey = `seq:pi:${prefix}:${year}`;

          let maxSeq = 0;
          const { data: remaining } = await supabase
            .from('proforma_invoices')
            .select('pi_number')
            .ilike('pi_number', pattern);
          (remaining || []).forEach(row => {
            const p = (row.pi_number || '').split('/');
            if (p.length >= 4) {
              const s = parseInt(p[3], 10);
              if (!isNaN(s) && s > maxSeq) maxSeq = s;
            }
          });

          // Check setting
          const { data: seqSetting } = await supabase
            .from('settings')
            .select('value')
            .eq('key', seqKey)
            .maybeSingle();
          const tracked = parseInt(seqSetting?.value || '0', 10);
          if (deletedSeq >= tracked || tracked > maxSeq) {
            await supabase.from('settings').upsert({
              key: seqKey,
              value: maxSeq.toString(),
              updated_at: new Date().toISOString()
            }, { onConflict: 'key' });
          }
        }
      }

      return true;
    }),

    resetAll: () => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return true; // Only cloud needs this manual web-bridge reset, local DB not supported via web-bridge

      // Delete all PI items
      await supabase.from('proforma_invoice_items').delete().neq('id', 0);

      // Unlink challans
      await supabase.from('challans').update({ pi_id: null }).neq('id', 0);
      await supabase.from('challan_items').update({ pi_item_id: null }).neq('id', 0);

      // Delete all PIs
      await supabase.from('proforma_invoices').delete().neq('id', 0);

      // Reset sequences
      await supabase.from('settings').delete().or('key.ilike.seq:pi:%,key.ilike.seq:bill:%');

      return true;
    }),

    getNextNumber: (applicantName, options = {}) => wrap(async () => {
      const supabase = getSupabase();
      const isSub = Boolean(options?.subcontract);
      if (!supabase) return isSub ? 'SC/PI-001' : 'PI-001';
      const year = new Date().getFullYear();
      let prefix = 'KADAL';
      if (applicantName) {
        const tokens = applicantName.split(/[\s./\\_-]+/).filter(Boolean);
        if (tokens.length >= 2) {
          const letters = tokens.map(t => t[0].toUpperCase()).join('');
          if (letters.length >= 2 && letters.length <= 6) prefix = letters;
        }
      }
      const head = isSub ? `SC/${prefix}/KADAL/${year}` : `${prefix}/KADAL/${year}`;
      const pattern = `${head}/%`;
      const seqKey = isSub ? `seq:sc_pi:${prefix}:${year}` : `seq:pi:${prefix}:${year}`;
      const seqIdx = isSub ? 4 : 3;

      let maxSeq = 0;
      const { data } = await supabase.from('proforma_invoices').select('pi_number').ilike('pi_number', pattern);
      (data || []).forEach(row => {
        const parts = (row.pi_number || '').split('/');
        if (parts.length > seqIdx) {
          const seq = parseInt(parts[seqIdx], 10);
          if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
        }
      });

      // Tracked sequence
      let tracked = 0;
      try {
        const { data: sRow } = await supabase.from('settings').select('value').eq('key', seqKey).maybeSingle();
        if (sRow && sRow.value) {
          const val = parseInt(sRow.value, 10);
          if (!isNaN(val) && val > tracked) tracked = val;
        }
      } catch (e) { }

      let nextSeq = Math.max(maxSeq, tracked) + 1;

      // Ensure uniqueness
      let isUnique = false;
      while (!isUnique) {
        const candidate = `${head}/${nextSeq}`;
        const { data: exist } = await supabase.from('proforma_invoices').select('id').eq('pi_number', candidate).limit(1);
        if (!exist || exist.length === 0) {
          isUnique = true;
        } else {
          nextSeq++;
        }
      }

      // Persist immediately
      try {
        await supabase.from('settings').upsert({
          key: seqKey,
          value: nextSeq.toString(),
          updated_at: new Date().toISOString()
        });
      } catch (e) { }

      return `${head}/${nextSeq}`;
    }),

    getNextBillNumber: (applicantName, options = {}) => wrap(async () => {
      const supabase = getSupabase();
      const isSub = Boolean(options?.subcontract);
      if (!supabase) return isSub ? 'SC-KA/BILL-001' : 'KA/BILL-001';
      const year = new Date().getFullYear();
      let prefix = 'KADAL';
      if (applicantName) {
        const tokens = applicantName.split(/[\s./\\_-]+/).filter(Boolean);
        if (tokens.length >= 2) {
          const letters = tokens.map(t => t[0].toUpperCase()).join('');
          if (letters.length >= 2 && letters.length <= 6) prefix = letters;
        }
      }
      const billHead = isSub ? `SC-KA/${prefix}/KADAL/${year}` : `KA/${prefix}/KADAL/${year}`;
      const pattern = `${billHead}/%`;
      const patternLegacy = isSub ? `SC/${prefix}/KADAL/${year}/%` : `${prefix}/KADAL/${year}/%`;
      const seqKey = isSub ? `seq:sc_bill:${prefix}:${year}` : `seq:bill:${prefix}:${year}`;

      let maxSeq = 0;
      const { data } = await supabase.from('proforma_invoices').select('bill_number').not('bill_number', 'is', null).or(`bill_number.ilike.${pattern},bill_number.ilike.${patternLegacy}`);
      (data || []).forEach(row => {
        const parts = (row.bill_number || '').split('/');
        if ((parts[0] === 'KA' || parts[0] === 'SC-KA') && parts.length >= 5) {
          const seq = parseInt(parts[4], 10);
          if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
        } else if (parts.length >= 4) {
          const seq = parseInt(parts[parts.length - 1], 10);
          if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
        }
      });

      let tracked = 0;
      try {
        const { data: sRow } = await supabase.from('settings').select('value').eq('key', seqKey).maybeSingle();
        if (sRow && sRow.value) {
          const val = parseInt(sRow.value, 10);
          if (!isNaN(val) && val > tracked) tracked = val;
        }
      } catch (e) { }

      let nextSeq = Math.max(maxSeq, tracked) + 1;

      let isUnique = false;
      while (!isUnique) {
        const candidate = `${billHead}/${nextSeq}`;
        const { data: exist } = await supabase.from('proforma_invoices').select('id').eq('bill_number', candidate).limit(1);
        if (!exist || exist.length === 0) {
          isUnique = true;
        } else {
          nextSeq++;
        }
      }

      try {
        await supabase.from('settings').upsert({
          key: seqKey,
          value: nextSeq.toString(),
          updated_at: new Date().toISOString()
        });
      } catch (e) { }

      return `${billHead}/${nextSeq}`;
    }),

    getUsedChallanIds: () => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return [];
      const { data } = await supabase.from('proforma_invoices').select('challan_ids').neq('status', 'CANCELLED');
      const used = new Set();
      (data || []).forEach(row => {
        try {
          const ids = typeof row.challan_ids === 'string' ? JSON.parse(row.challan_ids) : row.challan_ids;
          if (Array.isArray(ids)) ids.forEach(id => used.add(Number(id)));
        } catch (e) { }
      });
      return Array.from(used);
    }),

    exportPdf: (id) => wrap(async () => {
      throw new Error('Please use the browser Print button in the web version for high quality direct printing or saving as PDF');
    }),

    getPiReconciliation: (id) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return null;
      const { data: pi, error: pErr } = await supabase.from('proforma_invoices').select('*, items:proforma_invoice_items(*)').eq('id', id).single();
      if (pErr) throw pErr;

      const { data: challans } = await supabase.from('challans').select('*').eq('pi_id', id).eq('status', 'ACTIVE');
      const piItems = pi.items || [];
      let totalOrdered = 0;
      let totalDispatched = 0;
      let totalReceived = 0;

      const chIds = (challans || []).map(c => c.id);
      let chItems = [];
      if (chIds.length > 0) {
        const { data: ciData } = await supabase.from('challan_items').select('*').in('challan_id', chIds);
        chItems = ciData || [];
      }

      const reconciledItems = piItems.map(item => {
        const orderQty = Number(item.quantity) || 0;
        totalOrdered += orderQty;
        let dispatched = 0;
        let received = 0;
        chItems.filter(ci => ci.item_id === item.item_id || ci.pi_item_id === item.id).forEach(row => {
          dispatched += Number(row.quantity) || 0;
          received += Number(row.received_quantity) || 0;
        });
        totalDispatched += dispatched;
        totalReceived += received;
        const shortage = Math.max(0, dispatched - received);
        const remainingToReceive = Math.max(0, orderQty - received);
        const pct = orderQty > 0 ? Math.min(100, Math.round((received / orderQty) * 100)) : 100;
        return {
          ...item,
          orderQuantity: orderQty,
          dispatchedQuantity: dispatched,
          receivedQuantity: received,
          shortageQuantity: shortage,
          remainingToReceive,
          fulfillmentPct: pct,
          isFullyReceived: received >= orderQty && orderQty > 0
        };
      });

      const allItemsFull = reconciledItems.every(i => i.isFullyReceived);
      const is100PercentReceived = totalOrdered > 0 && (allItemsFull || totalReceived >= totalOrdered);
      const overallPct = totalOrdered > 0 ? Math.min(100, Math.round((totalReceived / totalOrdered) * 100)) : 100;

      return {
        pi,
        items: reconciledItems,
        challans: challans || [],
        totalOrdered,
        totalDispatched,
        totalReceived,
        overallFulfillmentPct: overallPct,
        is100PercentReceived,
        canTransferToBill: is100PercentReceived && pi.status !== 'BILLED'
      };
    }),

    transferToBill: (id, customBillNumber, customBillDate) => wrap(async () => {
      const recon = await webBridge.finance.getPiReconciliation(id);
      if (!recon?.data) throw new Error('PI not found or reconciliation failed');
      if (!recon.data.is100PercentReceived) {
        throw new Error('PI cannot be transferred to Bill: 100% of order quantities must be received from Recipient side first.');
      }
      const pi = recon.data.pi;
      if (pi.status === 'BILLED' || pi.bill_number) {
        throw new Error(`This PI has already been transferred to Bill (${pi.bill_number}).`);
      }

      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      let billNumber = (customBillNumber && customBillNumber.trim()) ? customBillNumber.trim() : null;
      if (!billNumber) {
        const nextBillNumber = await webBridge.finance.getNextBillNumber(pi.applicant_name);
        billNumber = nextBillNumber.data || nextBillNumber;
      }
      const billDate = customBillDate || new Date().toISOString();
      const challanIds = (recon.data.challans || []).map(c => c.id);
      const challanNumbers = (recon.data.challans || []).map(c => c.challan_number).join(', ');

      const { error: upErr } = await supabase.from('proforma_invoices').update({
        bill_number: billNumber,
        bill_date: billDate,
        challan_ids: challanIds,
        challan_numbers: challanNumbers,
        status: 'BILLED'
      }).eq('id', id);
      if (upErr) throw upErr;

      return { id, billNumber, billDate, challanNumbers };
    })
  },

  // Update (Mocked for web)
  update: {
    check: () => wrap(async () => { console.log('Update check mocked in web'); return true; }),
    onDownloadProgress: () => () => { },
    onUpdateAvailable: () => () => { },
    onUpdateError: () => () => { },
  }
};
