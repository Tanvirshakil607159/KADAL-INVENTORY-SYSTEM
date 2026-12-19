-- Optional Supabase Migration: Subcontract Module Dedicated Columns
-- Note: The Subcontract module works out-of-the-box without running this script
-- via dual-layer metadata tagging ([SUBCONTRACT], SC-* document prefixes).

ALTER TABLE items ADD COLUMN IF NOT EXISTS is_subcontract BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE items ADD COLUMN IF NOT EXISTS subcontract_role TEXT;
ALTER TABLE items ADD COLUMN IF NOT EXISTS subcontract_client TEXT;
ALTER TABLE items ADD COLUMN IF NOT EXISTS subcontract_ref TEXT;

ALTER TABLE proforma_invoices ADD COLUMN IF NOT EXISTS is_subcontract BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE issues ADD COLUMN IF NOT EXISTS is_subcontract BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE challans ADD COLUMN IF NOT EXISTS is_subcontract BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE gate_passes ADD COLUMN IF NOT EXISTS is_subcontract BOOLEAN NOT NULL DEFAULT FALSE;
