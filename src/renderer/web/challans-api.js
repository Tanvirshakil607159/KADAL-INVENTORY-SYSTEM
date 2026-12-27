import { getSupabase } from './supabase-client';
import { isSubcontractChallan, stripSubcontractTags } from '../../shared/subcontract-utils.mjs';
import { enrichChallansWithMultiPiCloud } from '../../shared/multi-pi-reconciliation.mjs';

// Challan lookup for the public verification page (QR code on the printed challan).
// Everything else about challans runs through desktop-core.

function stripTruckTag(notes) {
  if (!notes) return null;
  const cleaned = String(notes).replace(/\s*\[(?:TRUCK_NO|TRACK_NO):[^\]]+\]\s*/gi, ' ').trim();
  return stripSubcontractTags(cleaned);
}

function normalizeChallanTruck(record) {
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
    await enrichChallansWithMultiPiCloud(supabase, challan);
    return challan;
  },
};
