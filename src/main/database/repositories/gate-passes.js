const { dbPrepare, getSupabase, isCloudEnabled } = require('../connection');
const { isSubcontractGatePass, matchesScope } = require('../../../shared/subcontract-utils');
const { fetchAllRows } = require('../../utils/cloud-fetch');

function seqAfterPrefix(number, head) {
  if (!number || !number.toUpperCase().startsWith(head.toUpperCase())) return NaN;
  return parseInt(number.slice(head.length), 10);
}

const GatePassRepo = {
  async getAll(filters = {}) {
    if (isCloudEnabled()) {
      let query = getSupabase().from('gate_passes').select(`
        *, users!gate_passes_created_by_fkey (full_name)
      `).order('created_at', { ascending: false });

      if (filters.search) query = query.ilike('gate_pass_number', `%${filters.search}%`);
      const data = await fetchAllRows(query);
      return data
        .map(gp => ({
          ...gp,
          is_subcontract: isSubcontractGatePass(gp),
          isSubcontract: isSubcontractGatePass(gp),
          created_by_name: gp.users?.full_name,
        }))
        .filter(gp => matchesScope(gp.is_subcontract, filters));
    }

    let where = []; let params = [];
    if (filters.search) { where.push('gp.gate_pass_number LIKE ?'); params.push(`%${filters.search}%`); }
    const w = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    return dbPrepare(`
      SELECT gp.*, u.full_name as created_by_name 
      FROM gate_passes gp 
      LEFT JOIN users u ON gp.created_by = u.id 
      ${w} ORDER BY gp.created_at DESC
    `).all(...params)
      .map(gp => ({
        ...gp,
        is_subcontract: isSubcontractGatePass(gp),
        isSubcontract: isSubcontractGatePass(gp),
      }))
      .filter(gp => matchesScope(gp.is_subcontract, filters));
  },

  async getById(id) {
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('gate_passes').select(`
        *, users!gate_passes_created_by_fkey (full_name)
      `).eq('id', id).single();
      if (error) throw error;
      if (data) data.created_by_name = data.users?.full_name;
      return data;
    }

    return dbPrepare(`
      SELECT gp.*, u.full_name as created_by_name 
      FROM gate_passes gp 
      LEFT JOIN users u ON gp.created_by = u.id 
      WHERE gp.id = ?
    `).get(id);
  },

  async create({ gatePassNumber, challanIds, polyBags, cartons, plasticBags, createdBy }) {
    // Check for duplicate gate pass number
    if (isCloudEnabled()) {
      const { data: existing } = await getSupabase().from('gate_passes').select('id').eq('gate_pass_number', gatePassNumber).single();
      if (existing) throw new Error(`Gate Pass number ${gatePassNumber} already exists`);
    } else {
      const existing = dbPrepare(`SELECT id FROM gate_passes WHERE gate_pass_number = ?`).get(gatePassNumber);
      if (existing) throw new Error(`Gate Pass number ${gatePassNumber} already exists`);
    }

    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('gate_passes').insert([{
        gate_pass_number: gatePassNumber,
        challan_ids: JSON.stringify(challanIds),
        poly_bags: polyBags || 0,
        cartons: cartons || 0,
        plastic_bags: plasticBags || 0,
        created_by: createdBy
      }]).select().single();
      if (error) throw error;
      return data.id;
    }

    return dbPrepare(`
      INSERT INTO gate_passes (gate_pass_number, challan_ids, poly_bags, cartons, plastic_bags, created_by) 
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(gatePassNumber, JSON.stringify(challanIds), polyBags||0, cartons||0, plasticBags||0, createdBy).lastInsertRowid;
  },

  async getUsedChallanIds(excludeApprovalId = null) {
    const used = new Set();
    
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      // 1. Get from confirmed gate passes (not rejected)
      const gpData = await fetchAllRows(supabase.from('gate_passes').select('gate_pass_number, challan_ids'));
      (gpData || []).forEach(row => {
        if (row.gate_pass_number && !row.gate_pass_number.endsWith('-REJ')) {
          try {
            const ids = typeof row.challan_ids === 'string' ? JSON.parse(row.challan_ids) : row.challan_ids;
            if (Array.isArray(ids)) {
              ids.forEach(id => used.add(Number(id)));
            }
          } catch (e) {}
        }
      });
      
      // 2. Get from pending approval requests (skip the one being approved)
      const appData = await fetchAllRows(supabase.from('approvals').select('id, data').eq('type', 'CREATE_GATE_PASS').eq('status', 'PENDING'));
      (appData || []).forEach(row => {
        if (excludeApprovalId && row.id == excludeApprovalId) return; // skip self
        try {
          const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
          if (data.challanIds && Array.isArray(data.challanIds)) {
            data.challanIds.forEach(id => used.add(Number(id)));
          }
        } catch (e) {}
      });
    } else {
      // 1. Get from confirmed gate passes (not rejected)
      const rows = dbPrepare(`SELECT challan_ids, gate_pass_number FROM gate_passes WHERE gate_pass_number NOT LIKE '%-REJ'`).all();
      for (const row of rows) {
        try {
          const ids = JSON.parse(row.challan_ids);
          if (Array.isArray(ids)) ids.forEach(id => used.add(Number(id)));
        } catch (e) {}
      }

      // 2. Get from pending approval requests (skip the one being approved)
      const pendingRows = dbPrepare(`SELECT id, data FROM approvals WHERE type = 'CREATE_GATE_PASS' AND status = 'PENDING'`).all();
      for (const row of pendingRows) {
        if (excludeApprovalId && row.id == excludeApprovalId) continue; // skip self
        try {
          const data = JSON.parse(row.data);
          if (data.challanIds && Array.isArray(data.challanIds)) {
            data.challanIds.forEach(id => used.add(Number(id)));
          }
        } catch (e) {}
      }
    }

    const result = [...used];
    if (result.length > 0) console.log('[GatePass] Currently blocked Challan IDs:', result);
    return result;
  },

  async getNextNumber(prefix = 'GP') {
    const today = new Date();
    const dateStr = today.getFullYear().toString() + (today.getMonth()+1).toString().padStart(2,'0') + today.getDate().toString().padStart(2,'0');
    const head = `${prefix}-${dateStr}-`;
    const pattern = `${head}%`;
    
    if (isCloudEnabled()) {
      const { data } = await getSupabase()
        .from('gate_passes')
        .select('gate_pass_number')
        .ilike('gate_pass_number', pattern);
      let maxSeq = 0;
      (data || []).forEach(row => {
        const seq = seqAfterPrefix(row.gate_pass_number, head);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      });
      return `${head}${(maxSeq + 1).toString().padStart(4, '0')}`;
    }

    const rows = dbPrepare(`SELECT gate_pass_number FROM gate_passes WHERE gate_pass_number LIKE ?`).all(pattern);
    
    let maxSeq = 0;
    rows.forEach(row => {
      const seq = seqAfterPrefix(row.gate_pass_number, head);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    });
    
    let nextSeq = maxSeq + 1;
    let finalNumber = `${prefix}-${dateStr}-${nextSeq.toString().padStart(4, '0')}`;

    // Safety loop: ensure this number doesn't exist
    let isUnique = false;
    while (!isUnique) {
      finalNumber = `${prefix}-${dateStr}-${nextSeq.toString().padStart(4, '0')}`;
      let exists = false;
      if (isCloudEnabled()) {
        const { data } = await getSupabase()
          .from('gate_passes')
          .select('id')
          .eq('gate_pass_number', finalNumber)
          .limit(1);
        if (data && data.length > 0) exists = true;
      } else {
        const row = dbPrepare(`SELECT id FROM gate_passes WHERE gate_pass_number = ?`).get(finalNumber);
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
  async delete(id) {
    if (isCloudEnabled()) {
      const { error } = await getSupabase().from('gate_passes').delete().eq('id', id);
      if (error) throw error;
      return true;
    }
    dbPrepare('DELETE FROM gate_passes WHERE id = ?').run(id);
    return true;
  },

  async clearGatePassHistory() {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const { error: gpErr } = await supabase.from('gate_passes').delete().neq('id', 0);
      if (gpErr) throw gpErr;
      const { error: appErr } = await supabase.from('approvals').delete().eq('type', 'CREATE_GATE_PASS');
      if (appErr) throw appErr;
      return true;
    }
    dbPrepare('DELETE FROM gate_passes').run();
    dbPrepare("DELETE FROM approvals WHERE type = 'CREATE_GATE_PASS'").run();
    return true;
  }
};

module.exports = GatePassRepo;
