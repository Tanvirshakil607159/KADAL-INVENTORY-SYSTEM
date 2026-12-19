import { dayStartIso, dayEndIso } from '../utils/dateRange';
import { syncTiersToStock } from './tier-sync';
import { getSupabase } from './supabase-client';
import {
  isSubcontractChallan,
  encodeSubcontractText,
  stripSubcontractTags,
  matchesScope,
} from '../../shared/subcontract-utils.mjs';

function stripTruckTag(notes) {
  if (!notes) return null;
  const cleaned = String(notes).replace(/\s*\[(?:TRUCK_NO|TRACK_NO):[^\]]+\]\s*/gi, ' ').trim();
  return stripSubcontractTags(cleaned);
}

export function encodeChallanNotesWithTruck(notes, truckNumber, isSubcontract = false) {
  const cleanNotes = stripTruckTag(notes) || '';
  const cleanTruck = String(truckNumber || '').replace(/[\[\]\r\n]/g, '').trim();
  let combined = cleanNotes;
  if (cleanTruck) {
    const tag = `[TRUCK_NO:${cleanTruck}]`;
    combined = combined ? `${combined} ${tag}` : tag;
  }
  return encodeSubcontractText(combined, isSubcontract);
}

export function normalizeChallanTruck(record) {
  if (!record) return record;
  const rawNotes = record._raw_notes !== undefined ? record._raw_notes : record.notes;
  const isSub = isSubcontractChallan({ ...record, _raw_notes: rawNotes });
  let truck = record.truck_number || record.truckNumber || record.track_number || record.trackNumber || '';
  if (!truck && rawNotes) {
    const match = String(rawNotes).match(/\[(?:TRUCK_NO|TRACK_NO):([^\]]+)\]/i);
    if (match && match[1]) truck = match[1].trim();
  }
  const cleanTruck = String(truck || '').trim() || null;
  record._raw_notes = rawNotes;
  record.is_subcontract = isSub;
  record.isSubcontract = isSub;
  record.truck_number = cleanTruck;
  record.truckNumber = cleanTruck;
  record.track_number = cleanTruck;
  record.notes = stripTruckTag(rawNotes);
  return record;
}

export const challansApi = {
  getAll: async (filters = {}) => {
    const supabase = getSupabase();
    let query = supabase.from('challans').select(`
      *,
      challan_items:challan_items(quantity, items(name, buyer_name, style_name, order_number, purchase_no, unit_price, currency)),
      created_by_user:users!challans_created_by_fkey (full_name),
      cancelled_by_user:users!challans_cancelled_by_fkey (full_name)
    `).order('challan_date', { ascending: false });

    if (filters.status) query = query.eq('status', filters.status);
    if (filters.receivedStatus) query = query.eq('received_status', filters.receivedStatus);
    if (filters.piId) query = query.eq('pi_id', filters.piId);
    if (filters.onlyWithPi) query = query.not('pi_id', 'is', null);
    if (filters.receiverName) query = query.ilike('receiver_name', `%${filters.receiverName}%`);
    if (filters.dateFrom) query = query.gte('challan_date', dayStartIso(filters.dateFrom));
    if (filters.dateTo) query = query.lte('challan_date', dayEndIso(filters.dateTo));

    const limit = filters.limit || 2000;
    const { data, error } = await query.limit(limit);
    if (error) throw error;
    if (data) {
      data.forEach(d => {
        normalizeChallanTruck(d);
        d.created_by_name = d.created_by_user?.full_name;
        d.cancelled_by_name = d.cancelled_by_user?.full_name;
        const ci = d.challan_items || [];
        d.item_count = ci.length;
        d.total_quantity = ci.reduce((sum, item) => sum + (item.quantity || 0), 0);
        d.item_names = ci.map(item => item.items?.name).filter(Boolean).join(', ');
        d.buyer_names = [...new Set(ci.map(item => item.items?.buyer_name).filter(Boolean))].join(', ');
        d.style_names = [...new Set(ci.map(item => item.items?.style_name).filter(Boolean))].join(', ');
        d.order_numbers = [...new Set(ci.map(item => item.items?.order_number).filter(Boolean))].join(', ');
        d.purchase_nos = [...new Set(ci.map(item => item.items?.purchase_no).filter(Boolean))].join(', ');
      });

      const scopedData = data.filter(d => matchesScope(d.is_subcontract, filters));

      if (filters.search) {
        const s = filters.search.toLowerCase();
        return scopedData.filter(d => 
          (d.challan_number && d.challan_number.toLowerCase().includes(s)) ||
          (d.receiver_name && d.receiver_name.toLowerCase().includes(s)) ||
          (d.truck_number && d.truck_number.toLowerCase().includes(s)) ||
          (d.buyer_names && d.buyer_names.toLowerCase().includes(s)) ||
          (d.item_names && d.item_names.toLowerCase().includes(s)) ||
          (d.style_names && d.style_names.toLowerCase().includes(s)) ||
          (d.order_numbers && d.order_numbers.toLowerCase().includes(s)) ||
          (d.purchase_nos && d.purchase_nos.toLowerCase().includes(s))
        );
      }
      return scopedData;
    }
    return data;
  },
  getById: async (id) => {
    const { data, error } = await getSupabase().from('challans').select(`
      *,
      items:challan_items(*, items(*)),
      created_by_user:users!challans_created_by_fkey (full_name),
      cancelled_by_user:users!challans_cancelled_by_fkey (full_name)
    `).eq('id', id).single();
    if (error) throw error;
    if (data) {
      normalizeChallanTruck(data);
      data.created_by_name = data.created_by_user?.full_name;
      data.cancelled_by_name = data.cancelled_by_user?.full_name;
      data.items = (data.items || []).map(ci => {
        const item = ci.items || {};
        return {
          ...ci,
          item_name: item.name,
          item_code: item.item_code,
          size: item.size,
          color: item.color,
          buyer_name: item.buyer_name,
          style_name: item.style_name,
          purchase_no: item.purchase_no,
          order_quantity: item.order_quantity,
          current_stock: item.current_stock,
          order_number: item.order_number,
          unit_price: item.unit_price,
          currency: item.currency,
        };
      });
    }
    return data;
  },
  getByNumber: async (number) => {
    const supabase = getSupabase();
    if (!supabase) throw new Error('Supabase not configured');
    const { data: challan, error } = await supabase.from('challans').select(`
      *,
      created_by_user:users!challans_created_by_fkey (full_name),
      cancelled_by_user:users!challans_cancelled_by_fkey (full_name)
    `).eq('challan_number', number).maybeSingle();
    if (error) throw error;
    if (!challan) return null;

    normalizeChallanTruck(challan);
    challan.created_by_name = challan.created_by_user?.full_name;
    challan.cancelled_by_name = challan.cancelled_by_user?.full_name;

    const { data: items, error: itemsErr } = await supabase.from('challan_items').select('*, items(*)').eq('challan_id', challan.id);
    if (itemsErr) throw itemsErr;

    challan.items = (items || []).map(ci => {
      const item = ci.items || {};
      return {
        ...ci,
        item_name: item.name,
        item_code: item.item_code,
        size: item.size,
        color: item.color,
        buyer_name: item.buyer_name,
        style_name: item.style_name,
        purchase_no: item.purchase_no,
        order_quantity: item.order_quantity,
        current_stock: item.current_stock,
        order_number: item.order_number
      };
    });
    return challan;
  },
  create: async (rawData) => {
    const supabase = getSupabase();
    if (!String(rawData?.receiverName || '').trim()) throw new Error('Receiver name is required');
    const requiredTruck = String(rawData?.truckNumber ?? rawData?.truck_number ?? rawData?.trackNumber ?? rawData?.track_number ?? '').replace(/[\[\]\r\n]/g, '').trim();
    if (!requiredTruck) throw new Error('Truck Number is required');
    if (!rawData.items || rawData.items.length === 0) throw new Error('At least one item is required');
    const data = { ...rawData, truckNumber: requiredTruck, items: rawData.items.map(it => ({ ...it, itemId: it.itemId || it.item_id, quantity: Number(it.quantity) })) };

    // Validate stock before writing anything
    for (const item of data.items) {
      if (!(item.quantity > 0)) throw new Error('Quantity must be greater than 0');
      const { data: dbItem, error: dbErr } = await supabase.from('items').select('id, name, current_stock').eq('id', item.itemId).maybeSingle();
      if (dbErr) throw dbErr;
      if (!dbItem) throw new Error(`Item not found: ${item.itemId}`);
      if (Number(dbItem.current_stock) < item.quantity) {
        throw new Error(`Insufficient stock for "${dbItem.name}". Available: ${dbItem.current_stock}`);
      }
    }

    let linkedPiId = data.piId || data.pi_id || null;

    // Policy: If any item belongs to a specific active PI, automatically link this challan to that PI
    if (!linkedPiId && data.items && data.items.length > 0) {
      const itemIds = data.items.map(it => it.itemId || it.item_id).filter(Boolean);
      if (itemIds.length > 0) {
        try {
          const { data: piItems, error: piiErr } = await supabase
            .from('proforma_invoice_items')
            .select('id, pi_id, item_id, proforma_invoices!inner(id, status)')
            .in('item_id', itemIds)
            .neq('proforma_invoices.status', 'CANCELLED')
            .order('pi_id', { ascending: false });

          if (!piiErr && piItems && piItems.length > 0) {
            linkedPiId = piItems[0].pi_id;
          }
        } catch (err) {
          console.warn('[challansApi] Error auto-detecting PI for challan items:', err.message);
        }
      }
    }

    let piItemMap = {};
    if (linkedPiId) {
      try {
        const { data: pItems } = await supabase
          .from('proforma_invoice_items')
          .select('id, item_id')
          .eq('pi_id', linkedPiId);
        if (pItems) {
          pItems.forEach(piIt => {
            if (piIt.item_id) piItemMap[piIt.item_id] = piIt.id;
          });
        }
      } catch (err) {
        console.warn('[challansApi] Error fetching PI items for mapping:', err.message);
      }
    }

    // 1. Create challan (number allocated here, same format as the desktop app)
    const isSub = Boolean(data.isSubcontract || data.is_subcontract || /^SC-/i.test(data.challanNumber || ''));
    let challanNumber = data.challanNumber || await challansApi.getNextNumber({ subcontract: isSub });
    const rawTruck = String(data.truckNumber ?? data.truck_number ?? data.trackNumber ?? data.track_number ?? '').replace(/[\[\]\r\n]/g, '').trim() || null;
    const encodedNotes = encodeChallanNotesWithTruck(data.notes, rawTruck, isSub);
    const challanInsert = {
      challan_number: challanNumber,
      challan_date: data.challanDate || new Date().toISOString(),
      receiver_name: data.receiverName,
      receiver_contact: data.receiverContact || null,
      receiver_address: data.receiverAddress || null,
      notes: encodedNotes || null,
      status: 'ACTIVE'
    };
    if (linkedPiId) {
      challanInsert.pi_id = linkedPiId;
      challanInsert.received_status = 'PENDING';
    }

    let challan;
    let useTruckColumn = Boolean(rawTruck);
    for (let attempt = 0; ; attempt++) {
      const rowPayload = useTruckColumn
        ? { ...challanInsert, challan_number: challanNumber, truck_number: rawTruck }
        : { ...challanInsert, challan_number: challanNumber };
      const res = await supabase.from('challans').insert([rowPayload]).select().single();
      if (!res.error) { challan = res.data; break; }
      if (useTruckColumn && /truck_number/i.test(res.error.message || '')) {
        useTruckColumn = false;
        continue;
      }
      const duplicate = res.error.code === '23505' || /duplicate|unique/i.test(res.error.message || '');
      if (!duplicate || attempt >= 4 || data.challanNumber) throw res.error;
      challanNumber = await challansApi.getNextNumber({ subcontract: isSub });
    }

    // 2. Create challan items
    const challanItems = data.items.map(item => {
      const itemId = item.itemId || item.item_id;
      const piItem = item.piItemId || item.pi_item_id || piItemMap[itemId];
      const obj = {
        challan_id: challan.id,
        item_id: itemId,
        quantity: item.quantity,
        unit: item.unit,
        notes: item.notes || null
      };
      if (piItem) obj.pi_item_id = piItem;
      if (linkedPiId) obj.received_quantity = 0;
      return obj;
    });
    const { error: itemsErr } = await supabase.from('challan_items').insert(challanItems);
    if (itemsErr) throw itemsErr;

    // Update PI records
    if (linkedPiId) {
      try {
        const { data: allLinked } = await supabase
          .from('challans')
          .select('id, challan_number')
          .eq('pi_id', linkedPiId)
          .eq('status', 'ACTIVE');
        const ids = (allLinked || []).map(c => c.id);
        const numbers = (allLinked || []).map(c => c.challan_number).join(', ');
        await supabase
          .from('proforma_invoices')
          .update({ challan_ids: ids, challan_numbers: numbers, updated_at: new Date().toISOString() })
          .eq('id', linkedPiId);
      } catch (e) {
        console.warn('[challansApi] Error updating PI challan records:', e.message);
      }
    }

    // 3. Update stock (simplified for web) and write stock transactions
    const userRaw = sessionStorage.getItem('kadal_user');
    const user = userRaw ? JSON.parse(userRaw) : null;

    for (const item of data.items) {
      const { data: currentItem } = await supabase.from('items').select('current_stock').eq('id', item.itemId).single();
      const stockBefore = Number(currentItem?.current_stock) || 0;
      const newStock = stockBefore - item.quantity;
      await supabase.from('items').update({ current_stock: newStock }).eq('id', item.itemId);
      try { await syncTiersToStock(supabase, item.itemId); } catch (e) { console.warn('[Web] tier sync failed', e?.message); }

      // Log transaction
      await supabase.from('stock_transactions').insert([{
        item_id: item.itemId,
        type: 'OUT',
        quantity: item.quantity,
        stock_before: stockBefore,
        stock_after: newStock,
        challan_id: challan.id,
        reference: `Challan: ${challanNumber}`,
        notes: `Delivered to ${data.receiverName}`,
        created_by: user?.id || null
      }]);
    }

    return { success: true, id: challan.id, challanNumber };
  },
  getNextNumber: async (prefixArg) => {
    const supabase = getSupabase();
    let isSub = false;
    let prefix = typeof prefixArg === 'string' ? prefixArg : null;
    if (typeof prefixArg === 'object' && prefixArg !== null) {
      isSub = Boolean(prefixArg.subcontract);
      prefix = prefixArg.prefix || null;
    }
    if (!prefix) {
      const { data: setting } = await supabase.from('settings').select('value').eq('key', 'challan_prefix').maybeSingle();
      const basePrefix = setting?.value || 'KA';
      prefix = isSub ? `SC-${basePrefix}` : basePrefix;
    }
    // Same format as the desktop app: <prefix>-<yyyymmdd>-<seq>, local date
    const d = new Date();
    const dateStr = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const head = `${prefix}-${dateStr}-`;
    const { data, error } = await supabase.from('challans').select('challan_number').ilike('challan_number', `${head}%`);
    if (error) throw error;
    const taken = new Set((data || []).map(r => (r.challan_number || '').toUpperCase()));
    let maxSeq = 0;
    (data || []).forEach(r => {
      const seq = parseInt((r.challan_number || '').slice(head.length), 10);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    });
    let seq = maxSeq + 1;
    let candidate = `${head}${String(seq).padStart(4, '0')}`;
    while (taken.has(candidate.toUpperCase()) || taken.has(`${candidate}-REJ`.toUpperCase())) {
      seq++;
      candidate = `${head}${String(seq).padStart(4, '0')}`;
    }
    return candidate;
  },
  receive: async (id, receiptData) => {
    const supabase = getSupabase();
    const { receivedBy, receivedAt, receivedNotes, items } = receiptData;
    const dateVal = receivedAt || new Date().toISOString();

    if (items && Array.isArray(items)) {
      for (const it of items) {
        await supabase.from('challan_items').update({
          received_quantity: Number(it.receivedQuantity) || 0,
          rejection_quantity: Number(it.rejectionQuantity) || 0
        }).eq('id', it.id);
      }
    }

    let finalStatus = 'RECEIVED';
    if (items && items.some(it => (Number(it.receivedQuantity) || 0) < (Number(it.quantity) || 0))) {
      finalStatus = 'PARTIAL';
    }

    const { error } = await supabase.from('challans').update({
      received_status: finalStatus,
      received_at: dateVal,
      received_by: receivedBy || 'Recipient',
      received_notes: receivedNotes || null,
      updated_at: new Date().toISOString()
    }).eq('id', id);

    if (error) throw error;
    return { success: true, receivedStatus: finalStatus };
  },
  getPendingReceipt: async (filters = {}) => {
    return challansApi.getAll({ ...filters, onlyWithPi: true, receivedStatus: filters.receivedStatus || 'PENDING' });
  }
};
