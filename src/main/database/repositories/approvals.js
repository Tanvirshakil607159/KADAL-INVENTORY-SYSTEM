const { dbPrepare, getSupabase, isCloudEnabled } = require('../connection');

function mapApprovalTypeToAuditEntity(type) {
  switch (type) {
    case 'CREATE_ITEM':
    case 'UPDATE_ITEM':
      return 'item';
    case 'CREATE_CHALLAN':
      return 'challan';
    case 'CREATE_GATE_PASS':
      return 'gate_pass';
    case 'CREATE_ISSUE':
    case 'REISSUE_ITEM':
      return 'issue';
    case 'CREATE_REQUISITION':
      return 'requisition';
    case 'CREATE_PI':
    case 'UPDATE_PI':
      return 'proforma_invoice';
    default:
      return null;
  }
}

function extractActorFields(row, parsedData, usersMap = {}, fallbackApproverMap = {}) {
  const meta = (parsedData && typeof parsedData === 'object' ? parsedData._approvalMeta : null) || {};
  const requesterName =
    row.requester_name ||
    row.users?.full_name ||
    (row.requested_by && usersMap[row.requested_by]?.full_name) ||
    meta.requestedByName ||
    parsedData?.requesterName ||
    'Unknown';

  const approvedById =
    row.approved_by ||
    meta.decidedById ||
    fallbackApproverMap[row.id]?.userId ||
    null;

  const approverName =
    row.approver_user_name ||
    row.approved_by_name ||
    meta.decidedByName ||
    (approvedById && usersMap[approvedById]?.full_name) ||
    fallbackApproverMap[row.id]?.userName ||
    null;

  const approverRole =
    meta.decidedByRole ||
    (approvedById && usersMap[approvedById]?.role_name) ||
    null;

  const decidedAt =
    row.decided_at ||
    meta.decidedAt ||
    (row.status !== 'PENDING' ? (row.updated_at || row.created_at) : null);

  return {
    requester_name: requesterName,
    approved_by: approvedById,
    approver_name: approverName,
    approver_role: approverRole,
    decided_at: decidedAt,
    inventory_verified_by: meta.inventoryProcessedByName || null,
  };
}

async function fetchCloudApprovalRows(supabase, filters = {}, maxRows = 3000) {
  if (filters.status === 'PENDING') {
    let q = supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').eq('status', 'PENDING').order('created_at', { ascending: false });
    if (filters.requestedBy) q = q.eq('requested_by', filters.requestedBy);
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  }

  const pageSize = 1000;
  let all = [];
  let page = 0;
  while (all.length < maxRows) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    let q = supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').order('created_at', { ascending: false }).range(from, to);
    if (filters.status) q = q.eq('status', filters.status);
    if (filters.requestedBy) q = q.eq('requested_by', filters.requestedBy);
    const { data, error } = await q;
    if (error) throw error;
    if (!data || data.length === 0) break;
    all = all.concat(data);
    if (data.length < pageSize) break;
    page++;
  }
  return all;
}

async function loadCloudUsersAndFallbackApprovers(supabase, approvalRows = []) {
  const usersMap = {};
  const fallbackApproverMap = {};
  try {
    const { data: users } = await supabase.from('users').select('id, full_name, username, roles(name)');
    (users || []).forEach(u => {
      usersMap[u.id] = {
        full_name: u.full_name || u.username,
        role_name: u.roles?.name || null,
      };
    });

    // Resolve historical approvers from audit_logs for legacy rows that predate _approvalMeta
    const legacyApproved = (approvalRows || []).filter(r => {
      if (r.status === 'PENDING') return false;
      if (r.approved_by || r.approved_by_name) return false;
      let d = r.data;
      try { if (typeof d === 'string') d = JSON.parse(d); } catch (e) { d = null; }
      return !d?._approvalMeta?.decidedByName && !d?._approvalMeta?.decidedById;
    });

    if (legacyApproved.length > 0) {
      // 1) Direct approval audit logs (entity_type = 'approval')
      const legacyApprovalIds = legacyApproved.slice(0, 500).map(r => String(r.id));
      if (legacyApprovalIds.length > 0) {
        const { data: directLogs } = await supabase
          .from('audit_logs')
          .select('entity_id, user_id, action')
          .eq('entity_type', 'approval')
          .in('entity_id', legacyApprovalIds);
        (directLogs || []).forEach(l => {
          const aid = Number(l.entity_id);
          if (aid && l.user_id && usersMap[l.user_id]) {
            fallbackApproverMap[aid] = { userId: l.user_id, userName: usersMap[l.user_id].full_name };
          }
        });
      }

      // 2) Entity creation/update audit logs around approval updated_at
      const entityLinked = legacyApproved.filter(r => !fallbackApproverMap[r.id] && r.entity_id && mapApprovalTypeToAuditEntity(r.type));
      const entityIds = [...new Set(entityLinked.slice(0, 400).map(r => String(r.entity_id)))];
      if (entityIds.length > 0) {
        const { data: entityLogs } = await supabase
          .from('audit_logs')
          .select('entity_type, entity_id, user_id, created_at')
          .in('entity_id', entityIds)
          .order('created_at', { ascending: false })
          .limit(1000);
        const byKey = {};
        (entityLogs || []).forEach(l => {
          const k = `${l.entity_type}:${l.entity_id}`;
          if (!byKey[k]) byKey[k] = [];
          byKey[k].push(l);
        });
        entityLinked.forEach(r => {
          const et = mapApprovalTypeToAuditEntity(r.type);
          const candidates = byKey[`${et}:${r.entity_id}`] || [];
          if (candidates.length === 0) return;
          const targetTs = new Date(r.updated_at || r.created_at).getTime();
          let best = null;
          let bestDiff = Infinity;
          for (const c of candidates) {
            if (!c.user_id || !usersMap[c.user_id]) continue;
            const diff = Math.abs(new Date(c.created_at).getTime() - targetTs);
            if (diff <= 5 * 60 * 1000 && diff < bestDiff) {
              best = c;
              bestDiff = diff;
            }
          }
          if (best) {
            fallbackApproverMap[r.id] = { userId: best.user_id, userName: usersMap[best.user_id].full_name };
          }
        });
      }
    }
  } catch (e) {
    console.warn('[ApprovalsRepo] Approver enrichment warning:', e.message);
  }
  return { usersMap, fallbackApproverMap };
}

const ApprovalsRepo = {
  async getAll(filters = {}) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      let data;
      try {
        data = await fetchCloudApprovalRows(supabase, filters);
      } catch (error) {
        if (error.message && (error.message.includes('entity_id') || error.message.includes('column'))) {
          console.warn('[ApprovalsRepo] Cloud schema missing new columns. Data returned without links.');
          const { data: fallback, error: fErr } = await supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').order('created_at', { ascending: false });
          if (fErr) throw fErr;
          return fallback.map(a => {
            const parsedData = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
            return { ...a, ...extractActorFields(a, parsedData), data: parsedData };
          });
        }
        throw error;
      }

      if (filters.simple) {
        return data.map(a => {
          let parsedData = a.data;
          try {
            if (typeof a.data === 'string') parsedData = JSON.parse(a.data);
          } catch (e) {}
          return {
            ...a,
            ...extractActorFields(a, parsedData),
            data: parsedData
          };
        });
      }

      const { usersMap, fallbackApproverMap } = await loadCloudUsersAndFallbackApprovers(supabase, data);

      // Batch enrich STOCK_MOVEMENT items with item details
      let itemMap = {};
      try {
        const stockItemIds = [...new Set(data.filter(a => a.type === 'STOCK_MOVEMENT').map(a => {
          const d = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
          return d?.itemId;
        }).filter(Boolean))];

        if (stockItemIds.length > 0) {
          const chunkSize = 500;
          for (let i = 0; i < stockItemIds.length; i += chunkSize) {
            const chunk = stockItemIds.slice(i, i + chunkSize);
            const { data: items } = await getSupabase().from('items').select('id, name, item_code, order_number, color, size, order_quantity, current_stock, unit').in('id', chunk);
            (items || []).forEach(it => { itemMap[it.id] = it; });
          }
        }
      } catch (e) {
        console.warn('[ApprovalsRepo] Could not batch enrich items:', e.message);
      }

      // Batch enrich CREATE_GATE_PASS challans with challan & receiver details
      let challanMap = {};
      try {
        const gatePassChallanIds = [...new Set(data.filter(a => a.type === 'CREATE_GATE_PASS').flatMap(a => {
          const d = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
          return d?.challanIds || [];
        }).filter(Boolean))];

        if (gatePassChallanIds.length > 0) {
          const chunkSize = 500;
          for (let i = 0; i < gatePassChallanIds.length; i += chunkSize) {
            const chunk = gatePassChallanIds.slice(i, i + chunkSize);
            const { data: chs } = await getSupabase().from('challans').select('id, challan_number, receiver_name, receiver_contact, receiver_address, challan_date').in('id', chunk);
            (chs || []).forEach(c => { challanMap[c.id] = c; });
          }
        }
      } catch (e) {
        console.warn('[ApprovalsRepo] Could not batch enrich challans for gate passes:', e.message);
      }

      return data.map(a => {
        try {
          const parsedData = typeof a.data === 'string' ? JSON.parse(a.data) : a.data;
          if (a.type === 'STOCK_MOVEMENT' && parsedData && parsedData.itemId && itemMap[parsedData.itemId]) {
            const item = itemMap[parsedData.itemId];
            parsedData.itemName = parsedData.itemName || item.name;
            parsedData.itemCode = parsedData.itemCode || item.item_code;
            parsedData.orderNumber = parsedData.orderNumber || item.order_number;
            parsedData.color = parsedData.color || item.color;
            parsedData.size = parsedData.size || item.size;
            parsedData.orderQuantity = parsedData.orderQuantity ?? item.order_quantity;
            parsedData.currentStock = parsedData.currentStock ?? item.current_stock;
            parsedData.unit = parsedData.unit || item.unit;
          }
          if (a.type === 'CREATE_GATE_PASS' && parsedData && Array.isArray(parsedData.challanIds)) {
            const chs = parsedData.challanIds.map(id => challanMap[id]).filter(Boolean);
            if (chs.length > 0) {
              parsedData.challans = chs;
              const receivers = [...new Set(chs.map(c => c.receiver_name).filter(Boolean))];
              const contacts = [...new Set(chs.map(c => c.receiver_contact).filter(Boolean))];
              const addresses = [...new Set(chs.map(c => c.receiver_address).filter(Boolean))];
              parsedData.receiverName = parsedData.receiverName || receivers.join(', ');
              parsedData.receiverContact = parsedData.receiverContact || contacts.join(', ');
              parsedData.receiverAddress = parsedData.receiverAddress || addresses.join('; ');
            }
          }
          return { 
            ...a, 
            ...extractActorFields(a, parsedData, usersMap, fallbackApproverMap),
            data: parsedData,
            entityId: a.entity_id || null,
            entityNumber: a.entity_number || null
          };
        } catch (e) { return { ...a, ...extractActorFields(a, null, usersMap, fallbackApproverMap) }; }
      });
    }

    let sql = `
      SELECT a.*, u.full_name as requester_name, au.full_name as approver_user_name
      FROM approvals a 
      LEFT JOIN users u ON a.requested_by = u.id
      LEFT JOIN users au ON a.approved_by = au.id
    `;
    const params = [];
    let where = [];
    if (filters.status) {
      where.push(`a.status = ?`);
      params.push(filters.status);
    }
    if (filters.requestedBy) {
      where.push(`a.requested_by = ?`);
      params.push(filters.requestedBy);
    }
    if (where.length > 0) sql += ` WHERE ` + where.join(' AND ');
    sql += ` ORDER BY a.created_at DESC`;
    const rows = dbPrepare(sql).all(...params);
    return rows.map(r => {
      try {
        r.data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
        if (r.type === 'STOCK_MOVEMENT' && r.data && r.data.itemId) {
          const item = dbPrepare('SELECT * FROM items WHERE id = ?').get(r.data.itemId);
          if (item) {
            r.data.itemName = r.data.itemName || item.name;
            r.data.itemCode = r.data.itemCode || item.item_code;
            r.data.orderNumber = r.data.orderNumber || item.order_number;
            r.data.color = r.data.color || item.color;
            r.data.size = r.data.size || item.size;
            r.data.orderQuantity = r.data.orderQuantity ?? item.order_quantity;
            r.data.currentStock = r.data.currentStock ?? item.current_stock;
            r.data.unit = r.data.unit || item.unit;
          }
        }
        if (r.type === 'CREATE_GATE_PASS' && r.data && Array.isArray(r.data.challanIds) && r.data.challanIds.length > 0) {
          const placeholders = r.data.challanIds.map(() => '?').join(',');
          const chs = dbPrepare(`SELECT id, challan_number, receiver_name, receiver_contact, receiver_address, challan_date FROM challans WHERE id IN (${placeholders})`).all(...r.data.challanIds);
          if (chs && chs.length > 0) {
            r.data.challans = chs;
            const receivers = [...new Set(chs.map(c => c.receiver_name).filter(Boolean))];
            const contacts = [...new Set(chs.map(c => c.receiver_contact).filter(Boolean))];
            const addresses = [...new Set(chs.map(c => c.receiver_address).filter(Boolean))];
            r.data.receiverName = r.data.receiverName || receivers.join(', ');
            r.data.receiverContact = r.data.receiverContact || contacts.join(', ');
            r.data.receiverAddress = r.data.receiverAddress || addresses.join('; ');
          }
        }
        r.entityId = r.entity_id;
        r.entityNumber = r.entity_number;
        Object.assign(r, extractActorFields(r, r.data));
        return r;
      } catch (e) {
        console.error('[ApprovalsRepo] Failed to parse data for ID:', r.id);
        r.entityId = r.entity_id;
        r.entityNumber = r.entity_number;
        Object.assign(r, extractActorFields(r, null));
        return r;
      }
    });
  },

  async getById(id) {
    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const { data, error } = await supabase.from('approvals').select('*, users!approvals_requested_by_fkey(full_name)').eq('id', id).single();
      if (error) throw error;
      if (data) {
        data.entityId = data.entity_id;
        data.entityNumber = data.entity_number;
        try { 
          data.data = typeof data.data === 'string' ? JSON.parse(data.data) : data.data;
          if (data.type === 'STOCK_MOVEMENT' && data.data?.itemId) {
            const { data: item } = await supabase.from('items').select('*').eq('id', data.data.itemId).single();
            if (item) {
              data.data.itemName = data.data.itemName || item.name;
              data.data.itemCode = data.data.itemCode || item.item_code;
              data.data.orderNumber = data.data.orderNumber || item.order_number;
              data.data.color = data.data.color || item.color;
              data.data.size = data.data.size || item.size;
              data.data.orderQuantity = data.data.orderQuantity ?? item.order_quantity;
              data.data.currentStock = data.data.currentStock ?? item.current_stock;
              data.data.unit = data.data.unit || item.unit;
            }
          }
          if (data.type === 'CREATE_GATE_PASS' && Array.isArray(data.data?.challanIds) && data.data.challanIds.length > 0) {
            const { data: chs } = await supabase.from('challans').select('id, challan_number, receiver_name, receiver_contact, receiver_address, challan_date').in('id', data.data.challanIds);
            if (chs && chs.length > 0) {
              data.data.challans = chs;
              const receivers = [...new Set(chs.map(c => c.receiver_name).filter(Boolean))];
              const contacts = [...new Set(chs.map(c => c.receiver_contact).filter(Boolean))];
              const addresses = [...new Set(chs.map(c => c.receiver_address).filter(Boolean))];
              data.data.receiverName = data.data.receiverName || receivers.join(', ');
              data.data.receiverContact = data.data.receiverContact || contacts.join(', ');
              data.data.receiverAddress = data.data.receiverAddress || addresses.join('; ');
            }
          }
        } catch (e) {}
        const { usersMap, fallbackApproverMap } = await loadCloudUsersAndFallbackApprovers(supabase, [data]);
        Object.assign(data, extractActorFields(data, data.data, usersMap, fallbackApproverMap));
      }
      return data;
    }
    const row = dbPrepare(`
      SELECT a.*, u.full_name as requester_name, au.full_name as approver_user_name
      FROM approvals a 
      LEFT JOIN users u ON a.requested_by = u.id 
      LEFT JOIN users au ON a.approved_by = au.id
      WHERE a.id = ?
    `).get(id);
    if (row) {
      if (typeof row.data === 'string') {
        try { row.data = JSON.parse(row.data); } catch (e) {}
      }
      if (row.type === 'STOCK_MOVEMENT' && row.data && row.data.itemId) {
        const item = dbPrepare('SELECT * FROM items WHERE id = ?').get(row.data.itemId);
        if (item) {
          row.data.itemName = row.data.itemName || item.name;
          row.data.itemCode = row.data.itemCode || item.item_code;
          row.data.orderNumber = row.data.orderNumber || item.order_number;
          row.data.color = row.data.color || item.color;
          row.data.size = row.data.size || item.size;
          row.data.orderQuantity = row.data.orderQuantity ?? item.order_quantity;
          row.data.currentStock = row.data.currentStock ?? item.current_stock;
          row.data.unit = row.data.unit || item.unit;
        }
      }
      if (row.type === 'CREATE_GATE_PASS' && row.data && Array.isArray(row.data.challanIds) && row.data.challanIds.length > 0) {
        const placeholders = row.data.challanIds.map(() => '?').join(',');
        const chs = dbPrepare(`SELECT id, challan_number, receiver_name, receiver_contact, receiver_address, challan_date FROM challans WHERE id IN (${placeholders})`).all(...row.data.challanIds);
        if (chs && chs.length > 0) {
          row.data.challans = chs;
          const receivers = [...new Set(chs.map(c => c.receiver_name).filter(Boolean))];
          const contacts = [...new Set(chs.map(c => c.receiver_contact).filter(Boolean))];
          const addresses = [...new Set(chs.map(c => c.receiver_address).filter(Boolean))];
          row.data.receiverName = row.data.receiverName || receivers.join(', ');
          row.data.receiverContact = row.data.receiverContact || contacts.join(', ');
          row.data.receiverAddress = row.data.receiverAddress || addresses.join('; ');
        }
      }
      row.entityId = row.entity_id;
      row.entityNumber = row.entity_number;
      Object.assign(row, extractActorFields(row, row.data));
    }
    return row;
  },

  async create({ type, data, requestedBy }) {
    if (isCloudEnabled()) {
      const { data: inserted, error } = await getSupabase().from('approvals').insert([{
        type, data: JSON.stringify(data), requested_by: requestedBy
      }]).select().single();
      if (error) throw error;
      return inserted.id;
    }
    return dbPrepare(`
      INSERT INTO approvals (type, data, requested_by) 
      VALUES (?, ?, ?)
    `).run(type, JSON.stringify(data), requestedBy).lastInsertRowid;
  },

  /** Change the status only if it is still `fromStatus`. Returns false when someone else was first. */
  async changeStatusFrom(id, fromStatus, toStatus) {
    if (isCloudEnabled()) {
      const { data, error } = await getSupabase().from('approvals')
        .update({ status: toStatus, updated_at: new Date().toISOString() })
        .eq('id', id).eq('status', fromStatus).select('id');
      if (error) throw error;
      return (data || []).length > 0;
    }
    return dbPrepare('UPDATE approvals SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?')
      .run(toStatus, id, fromStatus).changes > 0;
  },

  async updateStatus(id, status, notes = null, entityId = null, entityNumber = null, actorInfo = {}) {
    const { approvedBy = null, approvedByName = null, approvedByRole = null, decidedAt = new Date().toISOString(), currentData = undefined } = actorInfo || {};
    let updatedDataStr = undefined;
    if (currentData !== undefined && currentData !== null) {
      const baseObj = typeof currentData === 'string'
        ? (() => { try { return JSON.parse(currentData); } catch (e) { return {}; } })()
        : (typeof currentData === 'object' ? { ...currentData } : {});
      baseObj._approvalMeta = {
        ...(baseObj._approvalMeta || {}),
        decidedById: approvedBy,
        decidedByName: approvedByName,
        decidedByRole: approvedByRole,
        decision: status,
        decidedAt,
      };
      updatedDataStr = JSON.stringify(baseObj);
    }

    if (isCloudEnabled()) {
      const supabase = getSupabase();
      const basePayload = {
        status,
        notes,
        updated_at: decidedAt,
      };
      if (updatedDataStr !== undefined) basePayload.data = updatedDataStr;
      if (entityId) basePayload.entity_id = entityId;
      if (entityNumber) basePayload.entity_number = entityNumber;

      const extendedPayload = {
        ...basePayload,
        ...(approvedBy ? { approved_by: approvedBy } : {}),
        ...(approvedByName ? { approved_by_name: approvedByName } : {}),
        decided_at: decidedAt,
      };

      const { error } = await supabase.from('approvals').update(extendedPayload).eq('id', id);
      if (error) {
        if (error.message && (error.message.includes('column') || error.message.includes('schema cache') || error.message.includes('approved_by') || error.message.includes('decided_at') || error.message.includes('entity_id'))) {
          const { error: retryErr } = await supabase.from('approvals').update(basePayload).eq('id', id);
          if (retryErr) {
            if (retryErr.message && (retryErr.message.includes('entity_id') || retryErr.message.includes('column'))) {
              const fallbackMinimal = { status, notes, updated_at: decidedAt };
              if (updatedDataStr !== undefined) fallbackMinimal.data = updatedDataStr;
              const { error: fErr } = await supabase.from('approvals').update(fallbackMinimal).eq('id', id);
              if (fErr) throw fErr;
            } else {
              throw retryErr;
            }
          }
        } else {
          throw error;
        }
      }
      return true;
    }

    if (updatedDataStr !== undefined) {
      try {
        return dbPrepare(`
          UPDATE approvals 
          SET status = ?, notes = ?, entity_id = ?, entity_number = ?, approved_by = ?, approved_by_name = ?, decided_at = ?, data = ?, updated_at = CURRENT_TIMESTAMP 
          WHERE id = ?
        `).run(status, notes, entityId, entityNumber, approvedBy, approvedByName, decidedAt, updatedDataStr, id);
      } catch (e) {
        return dbPrepare(`
          UPDATE approvals 
          SET status = ?, notes = ?, entity_id = ?, entity_number = ?, data = ?, updated_at = CURRENT_TIMESTAMP 
          WHERE id = ?
        `).run(status, notes, entityId, entityNumber, updatedDataStr, id);
      }
    }

    try {
      return dbPrepare(`
        UPDATE approvals 
        SET status = ?, notes = ?, entity_id = ?, entity_number = ?, approved_by = ?, approved_by_name = ?, decided_at = ?, updated_at = CURRENT_TIMESTAMP 
        WHERE id = ?
      `).run(status, notes, entityId, entityNumber, approvedBy, approvedByName, decidedAt, id);
    } catch (e) {
      return dbPrepare(`
        UPDATE approvals 
        SET status = ?, notes = ?, entity_id = ?, entity_number = ?, updated_at = CURRENT_TIMESTAMP 
        WHERE id = ?
      `).run(status, notes, entityId, entityNumber, id);
    }
  },

  async updateData(id, data) {
    let finalData = data;
    if (finalData && typeof finalData === 'object' && !finalData._approvalMeta) {
      try {
        if (isCloudEnabled()) {
          const { data: existing } = await getSupabase().from('approvals').select('data').eq('id', id).maybeSingle();
          const parsed = typeof existing?.data === 'string' ? JSON.parse(existing.data) : existing?.data;
          if (parsed?._approvalMeta) finalData = { ...finalData, _approvalMeta: parsed._approvalMeta };
        } else {
          const existing = dbPrepare('SELECT data FROM approvals WHERE id = ?').get(id);
          const parsed = typeof existing?.data === 'string' ? JSON.parse(existing.data) : existing?.data;
          if (parsed?._approvalMeta) finalData = { ...finalData, _approvalMeta: parsed._approvalMeta };
        }
      } catch (e) {}
    }
    if (isCloudEnabled()) {
      const { error } = await getSupabase().from('approvals').update({
        data: JSON.stringify(finalData)
      }).eq('id', id);
      if (error) throw error;
      return true;
    }
    return dbPrepare('UPDATE approvals SET data = ? WHERE id = ?').run(JSON.stringify(finalData), id);
  },

  async delete(id) {
    if (isCloudEnabled()) {
      const { error } = await getSupabase().from('approvals').delete().eq('id', id);
      if (error) throw error;
      return true;
    }
    return dbPrepare(`DELETE FROM approvals WHERE id = ?`).run(id);
  }
};

module.exports = ApprovalsRepo;
