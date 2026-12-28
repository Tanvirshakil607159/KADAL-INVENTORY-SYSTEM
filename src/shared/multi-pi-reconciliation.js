/**
 * Shared Multi-PI Challan, Recipient Receipt, PI Reconciliation & Bill helpers (CJS).
 * Mirror of multi-pi-reconciliation.mjs for Electron main process CommonJS modules.
 */

function matchChallanItemToPiLine(ci, pit) {
  if (!ci || !pit) return false;
  if (ci.pi_item_id !== null && ci.pi_item_id !== undefined) {
    return Number(ci.pi_item_id) === Number(pit.id);
  }
  const pitItemId = pit.item_id ?? pit.itemId;
  const ciItemId = ci.item_id ?? ci.itemId;
  if (!pitItemId || !ciItemId) return false;
  return Number(ciItemId) === Number(pitItemId);
}

function computePiFulfillment(pi, piItems = [], candidateChallanItems = [], challanById = {}) {
  const lines = Array.isArray(piItems) ? piItems : [];
  const activeCis = (candidateChallanItems || []).filter((ci) => {
    const ch = ci.challans || challanById[Number(ci.challan_id)];
    if (ch && ch.status && ch.status !== 'ACTIVE') return false;
    return true;
  });

  let sumLineOrder = 0;
  let totalDispatched = 0;
  let totalReceived = 0;
  let cappedReceived = 0;
  const matchedChallanIdSet = new Set();

  const reconciledItems = lines.map((item) => {
    const orderQty = Number(item.quantity) || 0;
    sumLineOrder += orderQty;

    let dispatched = 0;
    let received = 0;
    for (const ci of activeCis) {
      if (matchChallanItemToPiLine(ci, item)) {
        dispatched += Number(ci.quantity) || 0;
        received += Number(ci.received_quantity) || 0;
        const cid = Number(ci.challan_id || ci.challans?.id);
        if (cid) matchedChallanIdSet.add(cid);
      }
    }

    totalDispatched += dispatched;
    totalReceived += received;
    cappedReceived += Math.min(orderQty, received);

    const shortage = Math.max(0, dispatched - received);
    const remainingToReceive = Math.max(0, orderQty - received);
    const isFullyReceived = orderQty > 0 ? received >= orderQty : true;
    const pct = orderQty > 0
      ? (isFullyReceived ? 100 : Math.min(99, Math.round((received / orderQty) * 100)))
      : 100;

    return {
      ...item,
      orderQuantity: orderQty,
      dispatchedQuantity: dispatched,
      receivedQuantity: received,
      shortageQuantity: shortage,
      remainingToReceive,
      fulfillmentPct: pct,
      isFullyReceived,
    };
  });

  const totalOrdered = sumLineOrder || Number(pi?.total_quantity) || 0;
  const allItemsFull = lines.length > 0
    ? reconciledItems.every((i) => i.isFullyReceived)
    : (totalOrdered > 0 && totalReceived >= totalOrdered);

  const isBilled = Boolean(pi?.status === 'BILLED' || pi?.bill_number);
  const is100PercentReceived = isBilled || (totalOrdered > 0 && allItemsFull);
  const overallFulfillmentPct = isBilled
    ? 100
    : (totalOrdered > 0
      ? (is100PercentReceived ? 100 : Math.min(99, Math.round((cappedReceived / totalOrdered) * 100)))
      : 0);

  const matchedChallanIds = Array.from(matchedChallanIdSet);

  return {
    items: reconciledItems,
    totalOrdered,
    totalDispatched,
    totalReceived,
    overallFulfillmentPct,
    allItemsFull,
    is100PercentReceived,
    canTransferToBill: !isBilled && totalOrdered > 0 && allItemsFull,
    matchedChallanIds,
  };
}

async function fetchAllRows(queryFactory, pageSize = 1000) {
  let all = [];
  let page = 0;
  while (true) {
    const { data, error } = await queryFactory().range(page * pageSize, (page + 1) * pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all = all.concat(data);
    if (data.length < pageSize) break;
    page++;
  }
  return all;
}

/** Same, for extra details that must not stop the main record from loading. */
async function fetchOptionalRows(queryFactory) {
  try {
    return await fetchAllRows(queryFactory);
  } catch (err) {
    console.warn('[MultiPi] Could not read PI details:', err?.message);
    return [];
  }
}

async function fetchAllParallelRows(queryFactory, pageSize = 1000) {
  const first = await queryFactory(true).range(0, pageSize - 1);
  if (first.error) throw first.error;
  const rows = first.data || [];
  if (rows.length < pageSize) return rows;
  const total = first.count;
  if (typeof total === 'number' && total > pageSize) {
    const tasks = [];
    for (let from = pageSize; from < total; from += pageSize) {
      tasks.push(queryFactory(false).range(from, Math.min(from + pageSize, total) - 1));
    }
    const rest = await Promise.all(tasks);
    for (const r of rest) {
      if (r.error) throw r.error;
      if (r.data) rows.push(...r.data);
    }
    return rows;
  }
  for (let from = pageSize; ; from += pageSize) {
    const { data, error } = await queryFactory(false).range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < pageSize) break;
  }
  return rows;
}

function enrichChallansFromLookup(challansInput, allPis = [], piItemRows = []) {
  if (!challansInput) return challansInput;
  const isSingle = !Array.isArray(challansInput);
  const list = isSingle ? [challansInput] : challansInput;
  if (list.length === 0) return challansInput;

  const piById = new Map((allPis || []).map((p) => [Number(p.id), p]));
  const piItemById = new Map();
  const piItemsByInvItem = new Map();

  for (const r of piItemRows || []) {
    piItemById.set(Number(r.id), r);
    if (!piById.has(Number(r.pi_id)) || !r.item_id) continue;
    const key = Number(r.item_id);
    if (!piItemsByInvItem.has(key)) piItemsByInvItem.set(key, []);
    piItemsByInvItem.get(key).push(r);
  }

  for (const ch of list) {
    const cis = ch.items || ch.challan_items || [];
    const distinctPiIds = [];
    const addPiId = (pid) => {
      const num = Number(pid);
      if (num && piById.has(num) && !distinctPiIds.includes(num)) {
        distinctPiIds.push(num);
      }
    };

    let totalRecv = 0;
    for (const ci of cis) {
      totalRecv += Number(ci.received_quantity) || 0;
      let resolvedPit = ci.pi_item_id ? piItemById.get(Number(ci.pi_item_id)) : null;
      if (!resolvedPit && ci.item_id) {
        const candidates = piItemsByInvItem.get(Number(ci.item_id)) || [];
        if (candidates.length === 1) resolvedPit = candidates[0];
        else if (candidates.length > 1) {
          resolvedPit = candidates.find((c) => Number(c.pi_id) === Number(ch.pi_id)) || null;
        }
      }
      if (resolvedPit && piById.has(Number(resolvedPit.pi_id))) {
        const ownerPi = piById.get(Number(resolvedPit.pi_id));
        ci.item_pi_id = Number(ownerPi.id);
        ci.item_pi_number = ownerPi.pi_number;
        addPiId(ownerPi.id);
      } else {
        ci.item_pi_id = null;
        ci.item_pi_number = null;
      }
    }

    if (ch.pi_id) {
      const hdr = Number(ch.pi_id);
      if (piById.has(hdr)) {
        const existingIdx = distinctPiIds.indexOf(hdr);
        if (existingIdx > 0) {
          distinctPiIds.splice(existingIdx, 1);
          distinctPiIds.unshift(hdr);
        } else if (existingIdx === -1 && cis.length === 0) {
          distinctPiIds.unshift(hdr);
        } else if (existingIdx === -1 && distinctPiIds.length === 0) {
          distinctPiIds.push(hdr);
        }
      }
    }

    const piNumbers = distinctPiIds.map((id) => piById.get(id)?.pi_number).filter(Boolean);
    ch.pi_ids = distinctPiIds;
    ch.pi_numbers = piNumbers;
    ch.pi_number = piNumbers[0] || (ch.pi_id ? piById.get(Number(ch.pi_id))?.pi_number : null) || ch.pi_number || null;
    ch.pi_numbers_label = piNumbers.join(', ');
    if (ch.total_received_quantity === undefined || ch.total_received_quantity === null) {
      ch.total_received_quantity = totalRecv;
    }
  }

  return isSingle ? list[0] : list;
}

async function enrichChallansWithMultiPiCloud(supabase, challansInput) {
  if (!supabase || !challansInput) return challansInput;
  const isSingle = !Array.isArray(challansInput);
  const list = isSingle ? [challansInput] : challansInput;
  if (list.length === 0) return challansInput;

  const piItemIds = new Set();
  const unlinkedItemIds = new Set();

  for (const ch of list) {
    const cis = ch.items || ch.challan_items || [];
    for (const ci of cis) {
      if (ci.pi_item_id) piItemIds.add(Number(ci.pi_item_id));
      else if (ci.item_id) unlinkedItemIds.add(Number(ci.item_id));
    }
  }

  const allPisPromise = fetchOptionalRows(() => supabase
    .from('proforma_invoices')
    .select('id, pi_number, status')
    .neq('status', 'CANCELLED')
    .order('id'));

  let piItemRowsPromise;
  if (piItemIds.size + unlinkedItemIds.size > 400) {
    piItemRowsPromise = fetchAllParallelRows((withCount) => supabase
      .from('proforma_invoice_items')
      .select('id, pi_id, item_id', withCount ? { count: 'exact' } : undefined)
      .order('id')).catch((err) => {
        console.warn('[MultiPi] Could not read PI items:', err?.message);
        return [];
      });
  } else {
    const tasks = [];
    if (piItemIds.size > 0) {
      const ids = Array.from(piItemIds);
      tasks.push(fetchOptionalRows(() => supabase
        .from('proforma_invoice_items')
        .select('id, pi_id, item_id')
        .in('id', ids)
        .order('id')));
    }
    if (unlinkedItemIds.size > 0) {
      const ids = Array.from(unlinkedItemIds);
      tasks.push(fetchOptionalRows(() => supabase
        .from('proforma_invoice_items')
        .select('id, pi_id, item_id')
        .in('item_id', ids)
        .order('id')));
    }
    piItemRowsPromise = Promise.all(tasks).then((parts) => parts.flat());
  }

  const [allPis, piItemRows] = await Promise.all([allPisPromise, piItemRowsPromise]);
  return enrichChallansFromLookup(challansInput, allPis, piItemRows);
}

async function resolveMultiPiForItemsCloud(supabase, items = [], explicitPiId = null) {
  const itemIds = [...new Set((items || []).map((it) => Number(it.itemId || it.item_id)).filter(Boolean))];
  const explicit = explicitPiId ? Number(explicitPiId) : null;
  const affectedPiIds = new Set();
  if (explicit) affectedPiIds.add(explicit);

  const piItemsByInvItem = new Map();
  const piItemById = new Map();

  if (supabase && itemIds.length > 0) {
    const rows = await fetchOptionalRows(() => supabase
      .from('proforma_invoice_items')
      .select('id, pi_id, item_id, proforma_invoices!inner(id, status)')
      .in('item_id', itemIds)
      .neq('proforma_invoices.status', 'CANCELLED')
      .order('pi_id', { ascending: false })
      .order('id'));

    for (const r of rows || []) {
      piItemById.set(Number(r.id), r);
      const key = Number(r.item_id);
      if (!piItemsByInvItem.has(key)) piItemsByInvItem.set(key, []);
      piItemsByInvItem.get(key).push(r);
    }
  }

  const resolvedItems = (items || []).map((item) => {
    const itemId = Number(item.itemId || item.item_id);
    const givenPiItemId = item.piItemId || item.pi_item_id || null;
    if (givenPiItemId) {
      const known = piItemById.get(Number(givenPiItemId));
      if (known) affectedPiIds.add(Number(known.pi_id));
      return { ...item, resolvedPiItemId: Number(givenPiItemId) };
    }
    const candidates = piItemsByInvItem.get(itemId) || [];
    let chosen = null;
    if (explicit) chosen = candidates.find((c) => Number(c.pi_id) === explicit) || null;
    if (!chosen && candidates.length > 0) chosen = candidates[0];
    if (chosen) {
      affectedPiIds.add(Number(chosen.pi_id));
      return { ...item, resolvedPiItemId: Number(chosen.id) };
    }
    return { ...item, resolvedPiItemId: null };
  });

  const allPiIds = Array.from(affectedPiIds);
  const primaryPiId = explicit || allPiIds[0] || null;
  return {
    primaryPiId,
    affectedPiIds: allPiIds,
    resolvedItems,
  };
}

async function getAffectedPiIdsForChallanCloud(supabase, challanId) {
  const pids = new Set();
  if (!supabase || !challanId) return [];
  const { data: ch } = await supabase.from('challans').select('id, pi_id').eq('id', challanId).maybeSingle();
  if (ch?.pi_id) pids.add(Number(ch.pi_id));

  const { data: cis } = await supabase.from('challan_items').select('pi_item_id, item_id').eq('challan_id', challanId);
  const piItemIds = [...new Set((cis || []).map((c) => Number(c.pi_item_id)).filter(Boolean))];
  if (piItemIds.length > 0) {
    const { data: pits } = await supabase.from('proforma_invoice_items').select('id, pi_id').in('id', piItemIds);
    for (const p of pits || []) if (p.pi_id) pids.add(Number(p.pi_id));
  }
  return Array.from(pids);
}

async function fetchCandidateChallanItemsForPisCloud(supabase, piItemsList = []) {
  if (!supabase || !Array.isArray(piItemsList) || piItemsList.length === 0) return [];
  const piItemIds = [...new Set(piItemsList.map((p) => Number(p.id)).filter(Boolean))];
  const invItemIds = [...new Set(piItemsList.map((p) => Number(p.item_id ?? p.itemId)).filter(Boolean))];

  const ciMap = new Map();
  const selectCols = 'id, challan_id, item_id, pi_item_id, quantity, received_quantity, challans!inner(id, challan_number, challan_date, receiver_name, received_status, received_at, received_by, received_notes, pi_id, status)';

  for (let i = 0; i < piItemIds.length; i += 300) {
    const chunk = piItemIds.slice(i, i + 300);
    const rows = await fetchAllRows(() => supabase
      .from('challan_items')
      .select(selectCols)
      .in('pi_item_id', chunk)
      .eq('challans.status', 'ACTIVE')
      .order('id'));
    for (const r of rows || []) ciMap.set(Number(r.id), r);
  }

  for (let i = 0; i < invItemIds.length; i += 300) {
    const chunk = invItemIds.slice(i, i + 300);
    const rows = await fetchAllRows(() => supabase
      .from('challan_items')
      .select(selectCols)
      .is('pi_item_id', null)
      .in('item_id', chunk)
      .eq('challans.status', 'ACTIVE')
      .order('id'));
    for (const r of rows || []) ciMap.set(Number(r.id), r);
  }

  return Array.from(ciMap.values());
}

async function syncAffectedPisCloud(supabase, piIds = []) {
  if (!supabase) return;
  const uniqueIds = [...new Set((piIds || []).map(Number).filter(Boolean))];
  if (uniqueIds.length === 0) return;

  for (const pid of uniqueIds) {
    try {
      const { data: pi } = await supabase
        .from('proforma_invoices')
        .select('id, pi_number, status, bill_number, total_quantity')
        .eq('id', pid)
        .maybeSingle();
      if (!pi || pi.status === 'BILLED' || pi.status === 'CANCELLED' || pi.bill_number) continue;

      const piItems = await fetchAllRows(() =>
        supabase.from('proforma_invoice_items').select('id, pi_id, item_id, quantity').eq('pi_id', pid).order('id')
      );
      const piItemIds = piItems.map((p) => Number(p.id)).filter(Boolean);
      const invItemIds = [...new Set(piItems.map((p) => Number(p.item_id)).filter(Boolean))];

      const ciMap = new Map();
      if (piItemIds.length > 0) {
        for (let i = 0; i < piItemIds.length; i += 300) {
          const chunk = piItemIds.slice(i, i + 300);
          const rows = await fetchAllRows(() => supabase
            .from('challan_items')
            .select('id, challan_id, item_id, pi_item_id, quantity, received_quantity, challans!inner(id, challan_number, status)')
            .in('pi_item_id', chunk)
            .eq('challans.status', 'ACTIVE')
            .order('id'));
          for (const r of rows || []) ciMap.set(Number(r.id), r);
        }
      }
      if (invItemIds.length > 0) {
        for (let i = 0; i < invItemIds.length; i += 300) {
          const chunk = invItemIds.slice(i, i + 300);
          const rows = await fetchAllRows(() => supabase
            .from('challan_items')
            .select('id, challan_id, item_id, pi_item_id, quantity, received_quantity, challans!inner(id, challan_number, status)')
            .is('pi_item_id', null)
            .in('item_id', chunk)
            .eq('challans.status', 'ACTIVE')
            .order('id'));
          for (const r of rows || []) ciMap.set(Number(r.id), r);
        }
      }

      const candidateCis = Array.from(ciMap.values());
      const recon = computePiFulfillment(pi, piItems, candidateCis);

      const challanNoById = new Map();
      for (const ci of candidateCis) {
        if (ci.challans?.id && ci.challans?.challan_number) {
          challanNoById.set(Number(ci.challans.id), ci.challans.challan_number);
        }
      }
      const sortedChallanIds = [...recon.matchedChallanIds].sort((a, b) => a - b);
      const challanNumbers = sortedChallanIds.map((cid) => challanNoById.get(cid)).filter(Boolean).join(', ');

      let newStatus = pi.status;
      if (recon.is100PercentReceived) newStatus = 'DELIVERED';
      else if (recon.totalReceived > 0) newStatus = 'PARTIALLY_DELIVERED';
      else if (recon.totalDispatched > 0) newStatus = 'IN_PRODUCTION';
      // Its last challan was cancelled or deleted: nothing is on the way any more
      else if (['IN_PRODUCTION', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(pi.status)) newStatus = 'APPROVED';

      const { error: syncErr } = await supabase
        .from('proforma_invoices')
        .update({
          challan_ids: sortedChallanIds,
          challan_numbers: challanNumbers || null,
          status: newStatus,
          updated_at: new Date().toISOString(),
        })
        .eq('id', pid);
      if (syncErr) throw syncErr;
    } catch (err) {
      console.warn(`[syncAffectedPisCloud] Failed syncing PI #${pid}:`, err?.message);
    }
  }
}

module.exports = {
  matchChallanItemToPiLine,
  computePiFulfillment,
  fetchCandidateChallanItemsForPisCloud,
  enrichChallansFromLookup,
  enrichChallansWithMultiPiCloud,
  resolveMultiPiForItemsCloud,
  getAffectedPiIdsForChallanCloud,
  syncAffectedPisCloud,
};
