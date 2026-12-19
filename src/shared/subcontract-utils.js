/**
 * Shared Subcontract scope tagging, parsing, and isolation helpers.
 * Dual-layer persistence: works across both Supabase Cloud (via invisible tags
 * in notes/remarks + dedicated SC-* document prefixes) and Local SQLite columns.
 */

const SC_TAG = '[SUBCONTRACT]';
const SC_TAG_REGEX = /\s*\[SUBCONTRACT\]\s*/gi;
const SC_ROLE_REGEX = /\s*\[SC_ROLE:(RAW|PRODUCT)\]\s*/i;
const SC_ROLE_GLOBAL_REGEX = /\s*\[SC_ROLE:[^\]]+\]\s*/gi;
const SC_CLIENT_REGEX = /\[SC_CLIENT:([^\]]+)\]/i;
const SC_CLIENT_GLOBAL_REGEX = /\s*\[SC_CLIENT:[^\]]+\]\s*/gi;
const SC_REF_REGEX = /\[SC_REF:([^\]]+)\]/i;
const SC_REF_GLOBAL_REGEX = /\s*\[SC_REF:[^\]]+\]\s*/gi;

function sanitizeTagValue(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/[\[\]\r\n]/g, ' ').trim();
}

function stripSubcontractTags(text) {
  if (text === null || text === undefined) return null;
  const cleaned = String(text)
    .replace(SC_TAG_REGEX, ' ')
    .replace(SC_ROLE_GLOBAL_REGEX, ' ')
    .replace(SC_CLIENT_GLOBAL_REGEX, ' ')
    .replace(SC_REF_GLOBAL_REGEX, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || null;
}

function extractSubcontractItemMeta(record) {
  if (!record) {
    return { isSubcontract: false, subcontractRole: null, subcontractClient: '', subcontractRef: '' };
  }
  const rawNotes = String(record._raw_notes ?? record.notes ?? '');
  const code = String(record.item_code ?? record.itemCode ?? '');
  const isSubcontract = Boolean(
    record.is_subcontract ||
    record.isSubcontract ||
    /^SC-\d+/i.test(code) ||
    /\[SUBCONTRACT\]/i.test(rawNotes) ||
    SC_ROLE_REGEX.test(rawNotes)
  );

  if (!isSubcontract) {
    return { isSubcontract: false, subcontractRole: null, subcontractClient: '', subcontractRef: '' };
  }

  const roleMatch = rawNotes.match(SC_ROLE_REGEX);
  const clientMatch = rawNotes.match(SC_CLIENT_REGEX);
  const refMatch = rawNotes.match(SC_REF_REGEX);
  const sourceType = String(record.source_type ?? record.sourceType ?? 'SOURCE').toUpperCase();

  const subcontractRole = (
    record.subcontract_role ||
    record.subcontractRole ||
    (roleMatch && roleMatch[1] ? roleMatch[1].toUpperCase() : null) ||
    (sourceType === 'PRODUCTION' ? 'PRODUCT' : 'RAW')
  );

  const subcontractClient = (
    record.subcontract_client ||
    record.subcontractClient ||
    (clientMatch && clientMatch[1] ? clientMatch[1].trim() : '')
  );

  const subcontractRef = (
    record.subcontract_ref ||
    record.subcontractRef ||
    (refMatch && refMatch[1] ? refMatch[1].trim() : '')
  );

  return {
    isSubcontract: true,
    subcontractRole,
    subcontractClient,
    subcontractRef,
  };
}

function encodeSubcontractItemNotes(notes, meta = {}) {
  const clean = stripSubcontractTags(notes) || '';
  if (!meta?.isSubcontract) return clean || null;

  const role = String(meta.subcontractRole || (meta.sourceType === 'PRODUCTION' ? 'PRODUCT' : 'RAW')).toUpperCase() === 'PRODUCT'
    ? 'PRODUCT'
    : 'RAW';
  const client = sanitizeTagValue(meta.subcontractClient);
  const ref = sanitizeTagValue(meta.subcontractRef);

  const tags = [SC_TAG, `[SC_ROLE:${role}]`];
  if (client) tags.push(`[SC_CLIENT:${client}]`);
  if (ref) tags.push(`[SC_REF:${ref}]`);

  return clean ? `${clean} ${tags.join(' ')}` : tags.join(' ');
}

function normalizeItemSubcontract(record) {
  if (!record) return record;
  const rawNotes = record._raw_notes !== undefined ? record._raw_notes : record.notes;
  const meta = extractSubcontractItemMeta({ ...record, _raw_notes: rawNotes });
  return {
    ...record,
    _raw_notes: rawNotes,
    is_subcontract: meta.isSubcontract,
    isSubcontract: meta.isSubcontract,
    subcontract_role: meta.subcontractRole,
    subcontractRole: meta.subcontractRole,
    subcontract_client: meta.subcontractClient,
    subcontractClient: meta.subcontractClient,
    subcontract_ref: meta.subcontractRef,
    subcontractRef: meta.subcontractRef,
    notes: stripSubcontractTags(rawNotes),
  };
}

function encodeSubcontractText(text, isSubcontract = true) {
  const clean = stripSubcontractTags(text) || '';
  if (!isSubcontract) return clean || null;
  return clean ? `${clean} ${SC_TAG}` : SC_TAG;
}

function isSubcontractItem(record) {
  return extractSubcontractItemMeta(record).isSubcontract;
}

function isSubcontractPi(record) {
  if (!record) return false;
  const piNo = String(record.pi_number ?? record.piNumber ?? '');
  const billNo = String(record.bill_number ?? record.billNumber ?? '');
  const rawNotes = String(record._raw_notes ?? record.notes ?? '');
  return Boolean(
    record.is_subcontract ||
    record.isSubcontract ||
    /^SC\//i.test(piNo) ||
    /^SC-KA\//i.test(billNo) ||
    /\[SUBCONTRACT\]/i.test(rawNotes)
  );
}

function isSubcontractIssue(record) {
  if (!record) return false;
  const issueNo = String(record.issue_id ?? record.issueId ?? '');
  const rawRemarks = String(record._raw_remarks ?? record.remarks ?? '');
  return Boolean(
    record.is_subcontract ||
    record.isSubcontract ||
    /^SC-ISS-/i.test(issueNo) ||
    /\[SUBCONTRACT\]/i.test(rawRemarks)
  );
}

function isSubcontractChallan(record) {
  if (!record) return false;
  const chNo = String(record.challan_number ?? record.challanNumber ?? '');
  const rawNotes = String(record._raw_notes ?? record.notes ?? '');
  return Boolean(
    record.is_subcontract ||
    record.isSubcontract ||
    /^SC-/i.test(chNo) ||
    /\[SUBCONTRACT\]/i.test(rawNotes)
  );
}

function isSubcontractGatePass(record) {
  if (!record) return false;
  const gpNo = String(record.gate_pass_number ?? record.gatePassNumber ?? '');
  return Boolean(
    record.is_subcontract ||
    record.isSubcontract ||
    /^SC-GP-/i.test(gpNo)
  );
}

function matchesScope(isSubcontractFlag, filters = {}) {
  if (filters?.includeAllScopes || filters?.includeSubcontract) return true;
  const wantSubcontract = Boolean(filters?.subcontract);
  return Boolean(isSubcontractFlag) === wantSubcontract;
}

module.exports = {
  SC_TAG,
  stripSubcontractTags,
  extractSubcontractItemMeta,
  encodeSubcontractItemNotes,
  normalizeItemSubcontract,
  encodeSubcontractText,
  isSubcontractItem,
  isSubcontractPi,
  isSubcontractIssue,
  isSubcontractChallan,
  isSubcontractGatePass,
  matchesScope,
};
