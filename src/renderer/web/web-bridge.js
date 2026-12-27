import bcrypt from 'bcryptjs';
import { getSupabase, getConnection, initSupabase, clearConnection } from './supabase-client';
import { challansApi } from './challans-api';
import { getWebUser, desktopOnly } from './web-user';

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

function safeParseJSON(val, fallback = {}) {
  if (typeof val === 'object' && val !== null) return val;
  try {
    return val ? JSON.parse(val) : fallback;
  } catch (err) {
    return fallback;
  }
}

// LIKE wildcards typed by the user must only match themselves
const escapeLike = (text) => String(text).replace(/[\\%_]/g, c => `\\${c}`);

// ---- Business modules ----
// Items, stock, challans, issues, reports... run the desktop app's own services in the browser
// (see desktop-core/entry.js), so both versions follow the same rules. Loaded on first use.
let corePromise = null;
function loadCore() {
  if (!corePromise) {
    corePromise = import('virtual:desktop-core').then((core) => {
      core.configure({ getSupabase, getWebUser });
      return core;
    }).catch((err) => {
      corePromise = null; // allow another try, e.g. after a lost connection
      throw err;
    });
  }
  return corePromise;
}

async function callCore(channel, args) {
  try {
    const core = await loadCore();
    return await core.invoke(channel, args);
  } catch (err) {
    console.error('[WebBridge Error]', channel, err.message);
    return { success: false, error: err.message };
  }
}

// Same names as in src/preload/index.js
const CORE_MODULES = {
  roles: ['getAll'],
  buyers: ['getAll', 'create', 'delete'],
  categories: ['getAll', 'create', 'update', 'delete'],
  units: ['getAll', 'create', 'delete'],
  suppliers: ['getAll', 'create', 'update', 'delete', 'getFieldSuggestions'],
  items: ['getAll', 'getById', 'create', 'update', 'delete', 'search', 'getDistinctValues', 'getNextCode', 'updateTier', 'reconcileStock'],
  stock: ['addMovement', 'getTransactions', 'getFieldSuggestions'],
  challans: ['getAll', 'getById', 'create', 'cancel', 'getNextNumber', 'getFieldSuggestions', 'exportPdf', 'exportExcel', 'getAllTotalDelivered', 'getTotalDelivered', 'delete', 'clearHistory', 'deleteSuggestion', 'receive', 'getPendingReceipt', 'linkToPi'],
  reports: ['stockReport', 'movementReport', 'monthlyStockMovementReport', 'lowStockReport', 'challanHistory', 'detailedChallanHistory', 'dailySummary', 'monthlySummary', 'exportExcel', 'exportPdf', 'issueReport', 'returnReport', 'factoryProductionReport', 'employeeOutstandingReport', 'issueReturnSummary', 'auditReport', 'subcontractReport'],
  approvals: ['getAll', 'getById', 'approve', 'reject', 'updateData'],
  gatePass: ['getAll', 'getById', 'create', 'delete', 'exportPdf', 'getNextNumber', 'getUsedChallanIds', 'clearHistory'],
  issues: ['getAll', 'getById', 'create', 'addItems', 'getNextId', 'getOutstandingItems', 'delete', 'exportPdf', 'exportExcel'],
  returns: ['getAll', 'getById', 'create'],
  recipients: ['getAll', 'create', 'update', 'delete'],
  production: ['getAll', 'create', 'createBatch', 'delete'],
  dashboard: ['getStats'],
  audit: ['getLogs'],
  warehouses: ['getAll', 'getById', 'create', 'update', 'delete', 'getStockByItem', 'getStockByWarehouse', 'transferStock', 'getNextCode'],
  warehouseZones: ['getByWarehouse', 'create', 'delete'],
  warehouseBins: ['getByZone', 'getByWarehouse', 'create', 'delete'],
  binStock: ['getByBin', 'adjust'],
  requisitions: ['getAll', 'getById', 'create', 'approve', 'reject', 'cancel', 'fulfill', 'delete', 'getNextNumber', 'getFieldSuggestions', 'exportPdf', 'exportExcel'],
  finance: ['getAll', 'getById', 'getByNumber', 'create', 'update', 'delete', 'resetAll', 'getNextNumber', 'getNextBillNumber', 'getUsedChallanIds', 'exportPdf', 'getPiReconciliation', 'transferToBill'],
};

const coreModules = Object.fromEntries(Object.entries(CORE_MODULES).map(([module, methods]) => [
  module,
  Object.fromEntries(methods.map((method) => [method, (...args) => callCore(`${module}:${method}`, args)])),
]));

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

// Only a Super Admin may create, change or remove a Super Admin account (same rule as the desktop app)
async function assertMayManageUser(targetId, roleId) {
  if (getWebUser()?.roleName === 'Super Admin') return;
  const supabase = getSupabase();
  const { data: role, error } = await supabase.from('roles').select('id').eq('name', 'Super Admin').maybeSingle();
  if (error) throw error;
  if (!role) return;
  let targetRoleId = null;
  if (targetId) {
    const { data: target, error: targetError } = await supabase.from('users').select('role_id').eq('id', targetId).maybeSingle();
    if (targetError) throw targetError;
    targetRoleId = target?.role_id;
  }
  if (Number(targetRoleId) === Number(role.id) || Number(roleId) === Number(role.id)) {
    throw new Error('Only a Super Admin can manage Super Admin accounts.');
  }
}

// The connection itself belongs to this browser; every other setting is shared through the cloud
const CONNECTION_KEYS = ['supabase_url', 'supabase_key'];
async function saveSettings(entries) {
  const shared = Object.entries(entries).filter(([key]) => !CONNECTION_KEYS.includes(key));
  if (shared.length > 0) {
    const supabase = getSupabase();
    if (!supabase) throw new Error('Supabase not configured');
    const updated_at = new Date().toISOString();
    const { error } = await supabase.from('settings')
      .upsert(shared.map(([key, value]) => ({ key, value, updated_at })), { onConflict: 'key' });
    if (error) throw error;
    if (corePromise) (await corePromise).settingsChanged();
  }
  if (CONNECTION_KEYS.some(key => key in entries)) {
    const { url, key } = { ...getConnection(), ...('supabase_url' in entries && { url: entries.supabase_url }), ...('supabase_key' in entries && { key: entries.supabase_key }) };
    if (url && key) initSupabase(url, key);
    else clearConnection();
  }
}

function startSession(user) {
  sessionStorage.setItem('kadal_user', JSON.stringify(user));
  return { success: true, user };
}

export const webBridge = {
  isWeb: true,
  ...coreModules,

  challans: {
    ...coreModules.challans,
    // Opened by scanning a challan's QR code, without login: keep it light
    getByNumber: (number) => wrap(() => challansApi.getByNumber(number)),
  },

  // Auth
  auth: {
    login: (username, password) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) throw new Error('Supabase not configured');

      // Password checked inside the database when the lockdown is installed (no hash in the browser)
      const rpcUser = await accountRpc('kadal_login', { p_username: username, p_password: password });
      if (rpcUser) {
        return startSession({
          id: rpcUser.id,
          username: rpcUser.username,
          fullName: rpcUser.full_name,
          roleId: rpcUser.role_id,
          roleName: rpcUser.role_name,
          role_name: rpcUser.role_name,
          permissions: safeParseJSON(rpcUser.permissions || '{}'),
          sessionToken: rpcUser.token,
        });
      }

      const { data: user, error } = await supabase
        .from('users')
        .select('*, roles(name, permissions)')
        .ilike('username', escapeLike(username))
        .maybeSingle();

      if (error) throw error;
      if (!user) throw new Error('Invalid username or password');
      if (!user.is_active) throw new Error('Account is deactivated');
      if (!bcrypt.compareSync(password, user.password_hash)) throw new Error('Invalid username or password');

      // Update last login
      await supabase.from('users').update({ last_login: new Date().toISOString() }).eq('id', user.id);

      return startSession({
        id: user.id,
        username: user.username,
        fullName: user.full_name,
        roleId: user.role_id,
        roleName: user.roles?.name,
        role_name: user.roles?.name,
        permissions: safeParseJSON(user.custom_permissions || user.roles?.permissions || '{}'),
      });
    }),
    // New accounts start inactive with the Operator role; an admin activates them
    register: (username, password, fullName) => wrap(async () => {
      if (!username || !password || !fullName) throw new Error('All fields are required');
      if (password.length < 4) throw new Error('Password must be at least 4 characters');
      const done = await accountRpc('kadal_register', { p_username: username, p_password: password, p_full_name: fullName });
      if (done !== undefined) return { success: true };

      const supabase = getSupabase();
      const { data: existing, error: findError } = await supabase.from('users').select('id').ilike('username', escapeLike(username)).limit(1);
      if (findError) throw findError;
      if (existing && existing.length > 0) throw new Error('Username already taken');
      const { data: role, error: roleError } = await supabase.from('roles').select('id').eq('name', 'Operator').maybeSingle();
      if (roleError) throw roleError;
      if (!role) throw new Error('Operator role not found. Please ask an administrator to create your account.');
      const { error } = await supabase.from('users').insert([{
        username, password_hash: bcrypt.hashSync(password, 10), full_name: fullName, role_id: role.id, is_active: false,
      }]);
      if (error) throw error;
      return { success: true };
    }),
    logout: () => wrap(async () => {
      const tok = sessionToken();
      if (tok) { try { await accountRpc('kadal_logout', { p_token: tok }); } catch (e) { /* ignore */ } }
      sessionStorage.removeItem('kadal_user');
      return true;
    }),
    getCurrentUser: () => wrap(async () => getWebUser()),
    syncSession: (user) => wrap(async () => {
      sessionStorage.setItem('kadal_user', JSON.stringify(user));
      return true;
    }),
    changePassword: (userId, oldPw, newPw) => wrap(async () => {
      if (!newPw || newPw.length < 4) throw new Error('Password must be at least 4 characters');
      const me = getWebUser();
      if (me?.sessionToken && Number(me.id) === Number(userId)) {
        const done = await accountRpc('kadal_change_password', { p_token: me.sessionToken, p_old: oldPw, p_new: newPw });
        if (done !== undefined) return true;
      }
      const supabase = getSupabase();
      const { data: user, error } = await supabase.from('users').select('password_hash').eq('id', userId).single();
      if (error) throw error;
      if (!bcrypt.compareSync(oldPw, user.password_hash)) throw new Error('Current password incorrect');
      const { error: saveError } = await supabase.from('users').update({ password_hash: bcrypt.hashSync(newPw, 10) }).eq('id', userId);
      if (saveError) throw saveError;
      return true;
    })
  },

  // Settings
  settings: {
    getAll: () => wrap(async () => {
      const settings = {};
      const supabase = getSupabase();
      if (supabase) {
        const { data, error } = await supabase.from('settings').select('key, value').order('key').limit(1000);
        if (error) throw error;
        data.forEach(s => { settings[s.key] = s.value; });
      }
      // The connection in use, whether typed in on this browser or read from config.json
      const { url, key } = getConnection();
      settings.supabase_url = url || '';
      settings.supabase_key = key || '';
      return settings;
    }),
    get: (key) => wrap(async () => {
      const supabase = getSupabase();
      if (!supabase) return null;
      const { data, error } = await supabase.from('settings').select('value').eq('key', key).maybeSingle();
      if (error) throw error;
      return data?.value ?? null;
    }),
    set: (key, value) => wrap(async () => { await saveSettings({ [key]: value }); return { success: true }; }),
    setBulk: (settings) => wrap(async () => { await saveSettings(settings || {}); return { success: true }; }),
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
      await assertMayManageUser(null, data.roleId);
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
      await assertMayManageUser(id, data.roleId);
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
      await assertMayManageUser(id);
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
      await assertMayManageUser(id);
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

  import: desktopOnly('Excel import'),
  backup: desktopOnly('Backup & Restore'),

  system: {
    getVersion: () => wrap(async () => `${(typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_APP_VERSION) || 'unknown'}-web`),
    clearData: () => wrap(async () => { throw new Error('Not available in web version'); }),
  },

  // Updates arrive with the page itself
  update: {
    check: () => wrap(async () => true),
    onDownloadProgress: () => () => { },
    onUpdateAvailable: () => () => { },
    onUpdateError: () => () => { },
  }
};
