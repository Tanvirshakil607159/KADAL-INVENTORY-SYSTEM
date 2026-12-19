const bcrypt = require('bcryptjs');

function runMigrations(db) {
  // Check if migrations table exists
  const check = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='_migrations'");
  
  if (check.length === 0) {
    db.run(`CREATE TABLE _migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
  }

  // Check if initial migration applied
  const applied = db.exec("SELECT * FROM _migrations WHERE name = '001-initial'");
  if (applied.length === 0 || applied[0].values.length === 0) {
    console.log('[DB] Running migration: 001-initial');
    applyInitialMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('001-initial')");
    console.log('[DB] Migration 001-initial applied successfully');
  }

  // NEW MIGRATION: 002-add-buyers-and-item-fields
  const applied2 = db.exec("SELECT * FROM _migrations WHERE name = '002-add-buyers-and-item-fields'");
  if (applied2.length === 0 || applied2[0].values.length === 0) {
    console.log('[DB] Running migration: 002-add-buyers-and-item-fields');
    applySecondMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('002-add-buyers-and-item-fields')");
    console.log('[DB] Migration 002-add-buyers-and-item-fields applied successfully');
  }
  // NEW MIGRATION: 003-add-unit-price
  const applied3 = db.exec("SELECT * FROM _migrations WHERE name = '003-add-unit-price'");
  if (applied3.length === 0 || applied3[0].values.length === 0) {
    console.log('[DB] Running migration: 003-add-unit-price');
    applyThirdMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('003-add-unit-price')");
    console.log('[DB] Migration 003-add-unit-price applied successfully');
  }

  // NEW MIGRATION: 004-add-units-and-currency
  const applied4 = db.exec("SELECT * FROM _migrations WHERE name = '004-add-units-and-currency'");
  if (applied4.length === 0 || applied4[0].values.length === 0) {
    console.log('[DB] Running migration: 004-add-units-and-currency');
    applyFourthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('004-add-units-and-currency')");
    console.log('[DB] Migration 004-add-units-and-currency applied successfully');
  }

  // NEW MIGRATION: 005-add-user-permissions
  const applied5 = db.exec("SELECT * FROM _migrations WHERE name = '005-add-user-permissions'");
  if (applied5.length === 0 || applied5[0].values.length === 0) {
    console.log('[DB] Running migration: 005-add-user-permissions');
    applyFifthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('005-add-user-permissions')");
    console.log('[DB] Migration 005-add-user-permissions applied successfully');
  }

  // NEW MIGRATION: 006-add-approvals
  const applied6 = db.exec("SELECT * FROM _migrations WHERE name = '006-add-approvals'");
  if (applied6.length === 0 || applied6[0].values.length === 0) {
    console.log('[DB] Running migration: 006-add-approvals');
    applySixthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('006-add-approvals')");
    console.log('[DB] Migration 006-add-approvals applied successfully');
  }

  // NEW MIGRATION: 007-add-order-fields
  const applied7 = db.exec("SELECT * FROM _migrations WHERE name = '007-add-order-fields'");
  if (applied7.length === 0 || applied7[0].values.length === 0) {
    console.log('[DB] Running migration: 007-add-order-fields');
    applySeventhMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('007-add-order-fields')");
    console.log('[DB] Migration 007-add-order-fields applied successfully');
  }

  // NEW MIGRATION: 008-add-gate-passes
  const applied8 = db.exec("SELECT * FROM _migrations WHERE name = '008-add-gate-passes'");
  if (applied8.length === 0 || applied8[0].values.length === 0) {
    console.log('[DB] Running migration: 008-add-gate-passes');
    applyEighthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('008-add-gate-passes')");
    console.log('[DB] Migration 008-add-gate-passes applied successfully');
  }
  // NEW MIGRATION: 009-add-approval-settings
  const applied9 = db.exec("SELECT * FROM _migrations WHERE name = '009-add-approval-settings'");
  if (applied9.length === 0 || applied9[0].values.length === 0) {
    console.log('[DB] Running migration: 009-add-approval-settings');
    applyNinthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('009-add-approval-settings')");
    console.log('[DB] Migration 009-add-approval-settings applied successfully');
  }
  // NEW MIGRATION: 010-add-gate-pass-approval
  const applied10 = db.exec("SELECT * FROM _migrations WHERE name = '010-add-gate-pass-approval'");
  if (applied10.length === 0 || applied10[0].values.length === 0) {
    console.log('[DB] Running migration: 010-add-gate-pass-approval');
    applyTenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('010-add-gate-pass-approval')");
    console.log('[DB] Migration 010-add-gate-pass-approval applied successfully');
  }
  // NEW MIGRATION: 011-update-roles
  const applied11 = db.exec("SELECT * FROM _migrations WHERE name = '011-update-roles'");
  if (applied11.length === 0 || applied11[0].values.length === 0) {
    console.log('[DB] Running migration: 011-update-roles');
    applyEleventhMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('011-update-roles')");
    console.log('[DB] Migration 011-update-roles applied successfully');
  }
  // NEW MIGRATION: 012-add-super-admin-user
  const applied12 = db.exec("SELECT * FROM _migrations WHERE name = '012-add-super-admin-user'");
  if (applied12.length === 0 || applied12[0].values.length === 0) {
    console.log('[DB] Running migration: 012-add-super-admin-user');
    applyTwelfthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('012-add-super-admin-user')");
    console.log('[DB] Migration 012-add-super-admin-user applied successfully');
  }
  // NEW MIGRATION: 013-fix-superadmin-login
  const applied13 = db.exec("SELECT * FROM _migrations WHERE name = '013-fix-superadmin-login'");
  if (applied13.length === 0 || applied13[0].values.length === 0) {
    console.log('[DB] Running migration: 013-fix-superadmin-login');
    applyThirteenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('013-fix-superadmin-login')");
    console.log('[DB] Migration 013-fix-superadmin-login applied successfully');
  }
  // NEW MIGRATION: 014-finalize-super-admin-rbac
  const applied14 = db.exec("SELECT * FROM _migrations WHERE name = '014-finalize-super-admin-rbac'");
  if (applied14.length === 0 || applied14[0].values.length === 0) {
    console.log('[DB] Running migration: 014-finalize-super-admin-rbac');
    applyFourteenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('014-finalize-super-admin-rbac')");
    console.log('[DB] Migration 014-finalize-super-admin-rbac applied successfully');
  }
  // NEW MIGRATION: 015-add-monitoring-role
  const applied15 = db.exec("SELECT * FROM _migrations WHERE name = '015-add-monitoring-role'");
  if (applied15.length === 0 || applied15[0].values.length === 0) {
    console.log('[DB] Running migration: 015-add-monitoring-role');
    applyFifteenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('015-add-monitoring-role')");
    console.log('[DB] Migration 015-add-monitoring-role applied successfully');
  }
  // NEW MIGRATION: 016-add-issue-module
  const applied16 = db.exec("SELECT * FROM _migrations WHERE name = '016-add-issue-module'");
  if (applied16.length === 0 || applied16[0].values.length === 0) {
    console.log('[DB] Running migration: 016-add-issue-module');
    applySixteenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('016-add-issue-module')");
    console.log('[DB] Migration 016-add-issue-module applied successfully');
  }
  // NEW MIGRATION: 017-enhance-issue-module
  const applied17 = db.exec("SELECT * FROM _migrations WHERE name = '017-enhance-issue-module'");
  if (applied17.length === 0 || applied17[0].values.length === 0) {
    console.log('[DB] Running migration: 017-enhance-issue-module');
    applySeventeenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('017-enhance-issue-module')");
    console.log('[DB] Migration 017-enhance-issue-module applied successfully');
  }
  // NEW MIGRATION: 018-add-approval-links
  const applied18 = db.exec("SELECT * FROM _migrations WHERE name = '018-add-approval-links'");
  if (applied18.length === 0 || applied18[0].values.length === 0) {
    console.log('[DB] Running migration: 018-add-approval-links');
    applyEighteenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('018-add-approval-links')");
    console.log('[DB] Migration 018-add-approval-links applied successfully');
  }

  // NEW MIGRATION: 019-enhance-issues-for-production
  const applied19 = db.exec("SELECT * FROM _migrations WHERE name = '019-enhance-issues-for-production'");
  if (applied19.length === 0 || applied19[0].values.length === 0) {
    console.log('[DB] Running migration: 019-enhance-issues-for-production');
    applyNineteenthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('019-enhance-issues-for-production')");
    console.log('[DB] Migration 019-enhance-issues-for-production applied successfully');
  }

  // NEW MIGRATION: 020-add-produced-item-to-issues
  const applied20 = db.exec("SELECT * FROM _migrations WHERE name = '020-add-produced-item-to-issues'");
  if (applied20.length === 0 || applied20[0].values.length === 0) {
    console.log('[DB] Running migration: 020-add-produced-item-to-issues');
    applyTwentiethMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('020-add-produced-item-to-issues')");
    console.log('[DB] Migration 020-add-produced-item-to-issues applied successfully');
  }

  // NEW MIGRATION: 021-add-source-type-to-items
  const applied21 = db.exec("SELECT * FROM _migrations WHERE name = '021-add-source-type-to-items'");
  if (applied21.length === 0 || applied21[0].values.length === 0) {
    console.log('[DB] Running migration: 021-add-source-type-to-items');
    applyTwentyFirstMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('021-add-source-type-to-items')");
    console.log('[DB] Migration 021-add-source-type-to-items applied successfully');
  }

  // NEW MIGRATION: 022-add-access-control-settings
  const applied22 = db.exec("SELECT * FROM _migrations WHERE name = '022-add-access-control-settings'");
  if (applied22.length === 0 || applied22[0].values.length === 0) {
    console.log('[DB] Running migration: 022-add-access-control-settings');
    applyTwentySecondMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('022-add-access-control-settings')");
    console.log('[DB] Migration 022-add-access-control-settings applied successfully');
  }

  // NEW MIGRATION: 023-add-warehouses-and-barcodes
  const applied23 = db.exec("SELECT * FROM _migrations WHERE name = '023-add-warehouses-and-barcodes'");
  if (applied23.length === 0 || applied23[0].values.length === 0) {
    console.log('[DB] Running migration: 023-add-warehouses-and-barcodes');
    applyTwentyThirdMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('023-add-warehouses-and-barcodes')");
    console.log('[DB] Migration 023-add-warehouses-and-barcodes applied successfully');
  }
  // NEW MIGRATION: 024-add-wms-zones-and-bins
  const applied24 = db.exec("SELECT * FROM _migrations WHERE name = '024-add-wms-zones-and-bins'");
  if (applied24.length === 0 || applied24[0].values.length === 0) {
    console.log('[DB] Running migration: 024-add-wms-zones-and-bins');
    applyTwentyFourthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('024-add-wms-zones-and-bins')");
    console.log('[DB] Migration 024-add-wms-zones-and-bins applied successfully');
  }

  // NEW MIGRATION: 025-add-merchandiser-role
  const applied25 = db.exec("SELECT * FROM _migrations WHERE name = '025-add-merchandiser-role'");
  if (applied25.length === 0 || applied25[0].values.length === 0) {
    console.log('[DB] Running migration: 025-add-merchandiser-role');
    applyTwentyFifthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('025-add-merchandiser-role')");
    console.log('[DB] Migration 025-add-merchandiser-role applied successfully');
  }

  // NEW MIGRATION: 026-add-address-to-recipients
  const applied26 = db.exec("SELECT * FROM _migrations WHERE name = '026-add-address-to-recipients'");
  if (applied26.length === 0 || applied26[0].values.length === 0) {
    console.log('[DB] Running migration: 026-add-address-to-recipients');
    applyTwentySixthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('026-add-address-to-recipients')");
    console.log('[DB] Migration 026-add-address-to-recipients applied successfully');
  }

  // NEW MIGRATION: 027-add-requisitions
  const applied27 = db.exec("SELECT * FROM _migrations WHERE name = '027-add-requisitions'");
  if (applied27.length === 0 || applied27[0].values.length === 0) {
    console.log('[DB] Running migration: 027-add-requisitions');
    applyTwentySeventhMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('027-add-requisitions')");
    console.log('[DB] Migration 027-add-requisitions applied successfully');
  }

  // NEW MIGRATION: 028-add-requisition-settings
  const applied28 = db.exec("SELECT * FROM _migrations WHERE name = '028-add-requisition-settings'");
  if (applied28.length === 0 || applied28[0].values.length === 0) {
    console.log('[DB] Running migration: 028-add-requisition-settings');
    applyTwentyEighthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('028-add-requisition-settings')");
    console.log('[DB] Migration 028-add-requisition-settings applied successfully');
  }

  // NEW MIGRATION: 029-add-produced-item-ids-to-issues
  const applied29 = db.exec("SELECT * FROM _migrations WHERE name = '029-add-produced-item-ids-to-issues'");
  if (applied29.length === 0 || applied29[0].values.length === 0) {
    console.log('[DB] Running migration: 029-add-produced-item-ids-to-issues');
    applyTwentyNinthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('029-add-produced-item-ids-to-issues')");
    console.log('[DB] Migration 029-add-produced-item-ids-to-issues applied successfully');
  }

  // NEW MIGRATION: 030-normalize-buyer-names
  const applied30 = db.exec("SELECT * FROM _migrations WHERE name = '030-normalize-buyer-names'");
  if (applied30.length === 0 || applied30[0].values.length === 0) {
    console.log('[DB] Running migration: 030-normalize-buyer-names');
    applyThirtiethMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('030-normalize-buyer-names')");
    console.log('[DB] Migration 030-normalize-buyer-names applied successfully');
  }

  // NEW MIGRATION: 031-add-conversion-rate-to-items
  const applied31 = db.exec("SELECT * FROM _migrations WHERE name = '031-add-conversion-rate-to-items'");
  if (applied31.length === 0 || applied31[0].values.length === 0) {
    console.log('[DB] Running migration: 031-add-conversion-rate-to-items');
    applyThirtyFirstMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('031-add-conversion-rate-to-items')");
    console.log('[DB] Migration 031-add-conversion-rate-to-items applied successfully');
  }

  // NEW MIGRATION: 032-add-item-price-tiers
  const applied32 = db.exec("SELECT * FROM _migrations WHERE name = '032-add-item-price-tiers'");
  if (applied32.length === 0 || applied32[0].values.length === 0) {
    console.log('[DB] Running migration: 032-add-item-price-tiers');
    applyThirtySecondMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('032-add-item-price-tiers')");
    console.log('[DB] Migration 032-add-item-price-tiers applied successfully');
  }

  // NEW MIGRATION: 033-add-issue-approval-setting
  const applied33 = db.exec("SELECT * FROM _migrations WHERE name = '033-add-issue-approval-setting'");
  if (applied33.length === 0 || applied33[0].values.length === 0) {
    console.log('[DB] Running migration: 033-add-issue-approval-setting');
    applyThirtyThirdMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('033-add-issue-approval-setting')");
    console.log('[DB] Migration 033-add-issue-approval-setting applied successfully');
  }

  // NEW MIGRATION: 034-add-finance-module
  const applied34 = db.exec("SELECT * FROM _migrations WHERE name = '034-add-finance-module'");
  if (applied34.length === 0 || applied34[0].values.length === 0) {
    console.log('[DB] Running migration: 034-add-finance-module');
    applyThirtyFourthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('034-add-finance-module')");
    console.log('[DB] Migration 034-add-finance-module applied successfully');
  }

  // NEW MIGRATION: 035-add-pi-challan-lifecycle
  const applied35 = db.exec("SELECT * FROM _migrations WHERE name = '035-add-pi-challan-lifecycle'");
  if (applied35.length === 0 || applied35[0].values.length === 0) {
    console.log('[DB] Running migration: 035-add-pi-challan-lifecycle');
    applyThirtyFifthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('035-add-pi-challan-lifecycle')");
    console.log('[DB] Migration 035-add-pi-challan-lifecycle applied successfully');
  }

  // NEW MIGRATION: 036-add-reissue-approval-setting
  const applied36 = db.exec("SELECT * FROM _migrations WHERE name = '036-add-reissue-approval-setting'");
  if (applied36.length === 0 || applied36[0].values.length === 0) {
    console.log('[DB] Running migration: 036-add-reissue-approval-setting');
    applyThirtySixthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('036-add-reissue-approval-setting')");
    console.log('[DB] Migration 036-add-reissue-approval-setting applied successfully');
  }

  // NEW MIGRATION: 037-add-pi-approval-setting
  const applied37 = db.exec("SELECT * FROM _migrations WHERE name = '037-add-pi-approval-setting'");
  if (applied37.length === 0 || applied37[0].values.length === 0) {
    console.log('[DB] Running migration: 037-add-pi-approval-setting');
    applyThirtySeventhMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('037-add-pi-approval-setting')");
    console.log('[DB] Migration 037-add-pi-approval-setting applied successfully');
  }

  // NEW MIGRATION: 038-allow-transfer-stock-transactions
  const applied38 = db.exec("SELECT * FROM _migrations WHERE name = '038-allow-transfer-stock-transactions'");
  if (applied38.length === 0 || applied38[0].values.length === 0) {
    console.log('[DB] Running migration: 038-allow-transfer-stock-transactions');
    if (applyThirtyEighthMigration(db)) {
      db.run("INSERT INTO _migrations (name) VALUES ('038-allow-transfer-stock-transactions')");
      console.log('[DB] Migration 038-allow-transfer-stock-transactions applied successfully');
    }
  }

  // NEW MIGRATION: 039-add-approver-tracking
  const applied39 = db.exec("SELECT * FROM _migrations WHERE name = '039-add-approver-tracking'");
  if (applied39.length === 0 || applied39[0].values.length === 0) {
    console.log('[DB] Running migration: 039-add-approver-tracking');
    applyThirtyNinthMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('039-add-approver-tracking')");
    console.log('[DB] Migration 039-add-approver-tracking applied successfully');
  }

  // NEW MIGRATION: 040-add-track-number-to-challans
  const applied40 = db.exec("SELECT * FROM _migrations WHERE name = '040-add-track-number-to-challans'");
  if (applied40.length === 0 || applied40[0].values.length === 0) {
    console.log('[DB] Running migration: 040-add-track-number-to-challans');
    applyFortiethMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('040-add-track-number-to-challans')");
    console.log('[DB] Migration 040-add-track-number-to-challans applied successfully');
  }

  // NEW MIGRATION: 041-add-subcontract-module
  const applied41 = db.exec("SELECT * FROM _migrations WHERE name = '041-add-subcontract-module'");
  if (applied41.length === 0 || applied41[0].values.length === 0) {
    console.log('[DB] Running migration: 041-add-subcontract-module');
    applyFortyFirstMigration(db);
    db.run("INSERT INTO _migrations (name) VALUES ('041-add-subcontract-module')");
    console.log('[DB] Migration 041-add-subcontract-module applied successfully');
  }
}

// Warehouse transfers log a 'TRANSFER' stock transaction, but the original table only allowed
// IN / OUT / ADJUSTMENT, so every local transfer failed. SQLite cannot alter a CHECK constraint,
// so the table is rebuilt with the same columns and the wider CHECK.
function applyThirtyEighthMigration(db) {
  const res = db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='stock_transactions'");
  if (res.length === 0) return true;
  const createSql = res[0].values[0][0];
  if (createSql.includes("'TRANSFER'")) return true;
  const newSql = createSql
    .replace(/CHECK\s*\(\s*type\s+IN\s*\(\s*'IN'\s*,\s*'OUT'\s*,\s*'ADJUSTMENT'\s*\)\s*\)/i,
      "CHECK(type IN ('IN', 'OUT', 'ADJUSTMENT', 'TRANSFER'))")
    .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?stock_transactions"?/i, 'CREATE TABLE stock_transactions_new');
  if (!newSql.includes("'TRANSFER'")) {
    console.error('[DB] Migration 038: unexpected stock_transactions schema, skipped');
    return false;
  }
  const cols = db.exec('PRAGMA table_info(stock_transactions)')[0].values.map(r => `"${r[1]}"`).join(', ');
  const indexes = db.exec("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='stock_transactions' AND sql IS NOT NULL");
  const indexSql = indexes.length ? indexes[0].values.map(r => r[0]) : [];
  db.run('PRAGMA foreign_keys = OFF');
  db.run('BEGIN TRANSACTION');
  try {
    db.run(newSql);
    db.run(`INSERT INTO stock_transactions_new (${cols}) SELECT ${cols} FROM stock_transactions`);
    db.run('DROP TABLE stock_transactions');
    db.run('ALTER TABLE stock_transactions_new RENAME TO stock_transactions');
    for (const sql of indexSql) db.run(sql);
    db.run('COMMIT');
    return true;
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (rbErr) {}
    console.error('[DB] Migration 038 error:', e.message);
    return false;
  } finally {
    db.run('PRAGMA foreign_keys = ON');
  }
}


function applyThirtyFifthMigration(db) {
  try {
    // 1. Add columns to challans table
    try { db.run(`ALTER TABLE challans ADD COLUMN pi_id INTEGER REFERENCES proforma_invoices(id)`); } catch (e) {}
    try { db.run(`ALTER TABLE challans ADD COLUMN received_status TEXT DEFAULT 'PENDING'`); } catch (e) {}
    try { db.run(`ALTER TABLE challans ADD COLUMN received_at DATETIME`); } catch (e) {}
    try { db.run(`ALTER TABLE challans ADD COLUMN received_by TEXT`); } catch (e) {}
    try { db.run(`ALTER TABLE challans ADD COLUMN received_notes TEXT`); } catch (e) {}

    // 2. Add columns to challan_items table
    try { db.run(`ALTER TABLE challan_items ADD COLUMN received_quantity REAL DEFAULT 0`); } catch (e) {}
    try { db.run(`ALTER TABLE challan_items ADD COLUMN rejection_quantity REAL DEFAULT 0`); } catch (e) {}
    try { db.run(`ALTER TABLE challan_items ADD COLUMN pi_item_id INTEGER`); } catch (e) {}

    // 3. Relax status check constraint on proforma_invoices table
    db.run("PRAGMA foreign_keys = OFF;");
    db.run(`CREATE TABLE IF NOT EXISTS proforma_invoices_v2 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pi_number TEXT NOT NULL UNIQUE,
      bill_number TEXT,
      pi_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      bill_date DATETIME,
      recipient_id INTEGER REFERENCES recipients(id),
      applicant_name TEXT NOT NULL,
      applicant_address TEXT,
      beneficiary_name TEXT NOT NULL DEFAULT 'K.A. DESIGN ACCESSORIES LTD.',
      beneficiary_address TEXT DEFAULT '356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH',
      beneficiary_bin TEXT DEFAULT '',
      bank_details TEXT DEFAULT 'UNITED COMMERCIAL BANK PLC.\nTONGI BRANCH\n18, S.K. MANNAN TOWER, CHERAG ALI\nGAZIPUR-1712, BANGLADESH\nSWIFT CODE: UCBLBDDHTNG',
      buyer TEXT,
      challan_ids TEXT,
      challan_numbers TEXT,
      currency TEXT DEFAULT 'USD',
      currency_symbol TEXT DEFAULT '$',
      total_quantity REAL DEFAULT 0,
      total_amount REAL DEFAULT 0,
      amount_in_words TEXT,
      net_weight TEXT DEFAULT '250 KGS',
      gross_weight TEXT DEFAULT '260 KGS',
      terms_conditions TEXT DEFAULT 'CASH ON DELIVERY.',
      prepared_by TEXT DEFAULT 'Md. Ariful Rahman\nAccounts & Admin\nK. A. Design Accessories Ltd.',
      authorized_by TEXT DEFAULT 'Maksudha Akter Kumu\nChairman\nK.A. DESIGN ACCESSORIES LTD.',
      accepted_by TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      notes TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    const checkPi = db.exec("SELECT count(*) FROM proforma_invoices");
    if (checkPi.length > 0) {
      db.run(`INSERT INTO proforma_invoices_v2 SELECT * FROM proforma_invoices`);
      db.run(`DROP TABLE proforma_invoices`);
      db.run(`ALTER TABLE proforma_invoices_v2 RENAME TO proforma_invoices`);
      db.run(`CREATE INDEX IF NOT EXISTS idx_pi_number ON proforma_invoices(pi_number)`);
      db.run(`CREATE INDEX IF NOT EXISTS idx_pi_date ON proforma_invoices(pi_date)`);
      db.run(`CREATE INDEX IF NOT EXISTS idx_pi_recipient ON proforma_invoices(recipient_id)`);
    }
    db.run("PRAGMA foreign_keys = ON;");

    // 4. Backfill existing historical challans that were already invoiced/billed as 'RECEIVED'
    const usedChallanRows = db.exec("SELECT challan_ids FROM proforma_invoices WHERE challan_ids IS NOT NULL AND status != 'CANCELLED'");
    if (usedChallanRows.length > 0 && usedChallanRows[0].values.length > 0) {
      const usedIds = new Set();
      for (const row of usedChallanRows[0].values) {
        try {
          const ids = JSON.parse(row[0] || '[]');
          if (Array.isArray(ids)) ids.forEach(id => usedIds.add(id));
        } catch (e) {}
      }
      for (const chId of usedIds) {
        db.run(`UPDATE challans SET received_status = 'RECEIVED', received_at = CURRENT_TIMESTAMP, received_by = 'System (Historical)' WHERE id = ?`, [chId]);
        db.run(`UPDATE challan_items SET received_quantity = quantity WHERE challan_id = ?`, [chId]);
      }
    }
  } catch (err) {
    console.error('[DB] Migration 035 error:', err.message);
  }
}

function applyThirtyFourthMigration(db) {
  try {
    db.run(`CREATE TABLE IF NOT EXISTS proforma_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pi_number TEXT NOT NULL UNIQUE,
      bill_number TEXT,
      pi_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      bill_date DATETIME,
      recipient_id INTEGER REFERENCES recipients(id),
      applicant_name TEXT NOT NULL,
      applicant_address TEXT,
      beneficiary_name TEXT NOT NULL DEFAULT 'K.A. DESIGN ACCESSORIES LTD.',
      beneficiary_address TEXT DEFAULT '356/1, BLOCK-B, TEK KATHORA, SALNA, GAZIPUR-1703, BANGLADESH',
      beneficiary_bin TEXT DEFAULT '',
      bank_details TEXT DEFAULT 'UNITED COMMERCIAL BANK PLC.\nTONGI BRANCH\n18, S.K. MANNAN TOWER, CHERAG ALI\nGAZIPUR-1712, BANGLADESH\nSWIFT CODE: UCBLBDDHTNG',
      buyer TEXT,
      challan_ids TEXT,
      challan_numbers TEXT,
      currency TEXT DEFAULT 'USD',
      currency_symbol TEXT DEFAULT '$',
      total_quantity REAL DEFAULT 0,
      total_amount REAL DEFAULT 0,
      amount_in_words TEXT,
      net_weight TEXT DEFAULT '250 KGS',
      gross_weight TEXT DEFAULT '260 KGS',
      terms_conditions TEXT DEFAULT 'CASH ON DELIVERY.',
      prepared_by TEXT DEFAULT 'Md. Ariful Rahman\nAccounts & Admin\nK. A. Design Accessories Ltd.',
      authorized_by TEXT DEFAULT 'Maksudha Akter Kumu\nChairman\nK.A. DESIGN ACCESSORIES LTD.',
      accepted_by TEXT,
      status TEXT NOT NULL DEFAULT 'APPROVED',
      notes TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE INDEX IF NOT EXISTS idx_pi_number ON proforma_invoices(pi_number)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_pi_date ON proforma_invoices(pi_date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_pi_recipient ON proforma_invoices(recipient_id)`);

    db.run(`CREATE TABLE IF NOT EXISTS proforma_invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pi_id INTEGER NOT NULL REFERENCES proforma_invoices(id) ON DELETE CASCADE,
      sl_no INTEGER NOT NULL,
      challan_id INTEGER REFERENCES challans(id),
      item_id INTEGER REFERENCES items(id),
      item_description TEXT NOT NULL,
      po_style_no TEXT,
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'PCS',
      unit_price REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      notes TEXT
    )`);

    db.run(`CREATE INDEX IF NOT EXISTS idx_pi_items_pi ON proforma_invoice_items(pi_id)`);
  } catch (e) {
    console.error('[DB] Migration 034 error:', e.message);
  }
}

function applyThirtyThirdMigration(db) {
  try {
    db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_issue_approval', 'true', 'Require admin approval for all issues')");
    db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_reissue_approval', 'true', 'Require admin approval for reissues')");
  } catch (e) {
    console.error('[DB] Migration 033 error:', e.message);
  }
}

function applyTwentyNinthMigration(db) {
  try { db.run(`ALTER TABLE issues ADD COLUMN produced_item_ids TEXT`); } catch (e) {}
}

function applyTwentySixthMigration(db) {
  try { db.run(`ALTER TABLE recipients ADD COLUMN receiver_address TEXT`); } catch (e) {}
}

function applyTwentySeventhMigration(db) {
  // Requisitions table
  db.run(`CREATE TABLE IF NOT EXISTS requisitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requisition_no TEXT NOT NULL UNIQUE,
    recipient_id INTEGER REFERENCES recipients(id),
    requester_name TEXT,
    department TEXT,
    purpose TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','FULFILLED','CANCELLED')),
    requested_by TEXT,
    approved_by TEXT,
    notes TEXT,
    requisition_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by INTEGER REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    is_active INTEGER NOT NULL DEFAULT 1
  )`);

  // Requisition items table
  db.run(`CREATE TABLE IF NOT EXISTS requisition_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requisition_id INTEGER NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id),
    requested_quantity REAL NOT NULL CHECK(requested_quantity > 0),
    approved_quantity REAL NOT NULL DEFAULT 0,
    issued_quantity REAL NOT NULL DEFAULT 0,
    notes TEXT
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_requisition_items_req ON requisition_items(requisition_id)`);
}

function applyTwentyEighthMigration(db) {
  // Requisition settings
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('requisition_prefix', 'REQ', 'Requisition number prefix')");
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_requisition_approval', 'false', 'Require approval before requisitions can be fulfilled')");

  // Update all existing roles to include the requisition permission key
  // Super Admin & Admin: rw, Operator: rw, Inventory: rw, Challan: none, Monitoring: r, Merchandiser: r
  const roleUpdates = [
    { name: 'Super Admin', requisition: 'rw' },
    { name: 'Admin', requisition: 'rw' },
    { name: 'Operator', requisition: 'rw' },
    { name: 'Inventory', requisition: 'rw' },
    { name: 'Challan', requisition: 'none' },
    { name: 'Monitoring', requisition: 'r' },
    { name: 'Merchandiser', requisition: 'r' },
  ];
  for (const { name, requisition } of roleUpdates) {
    try {
      const rows = db.exec(`SELECT permissions FROM roles WHERE name = '${name}'`);
      if (rows.length > 0 && rows[0].values.length > 0) {
        const perms = JSON.parse(rows[0].values[0][0] || '{}');
        perms.requisition = requisition;
        db.run(`UPDATE roles SET permissions = ? WHERE name = '${name}'`, [JSON.stringify(perms)]);
      }
    } catch (e) { console.error('[DB] Failed to update role permissions for', name, e.message); }
  }
}

function applyTwentyFifthMigration(db) {
  // Inventory: rw (allows managing items, but restricted in UI), Reports: r
  const merchPerms = JSON.stringify({ inventory: 'rw', challan: 'none', reports: 'r', users: 'none', settings: 'none', backup: 'none', maintenance: 'none' });
  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Merchandiser', ?)", [merchPerms]);
}

function applyTwentyFirstMigration(db) {
  try { db.run(`ALTER TABLE items ADD COLUMN source_type TEXT NOT NULL DEFAULT 'SOURCE'`); } catch (e) {}
}

function applyTwentySecondMigration(db) {
  try {
    db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('allow_challan_to_issue', 'false', 'Allow Challan users to use Issue module')");
    db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('allow_inventory_to_produce', 'false', 'Allow Inventory users to use Production module')");
  } catch (e) {}
}

function applyNineteenthMigration(db) {
  try { db.run(`ALTER TABLE issues ADD COLUMN is_returnable INTEGER NOT NULL DEFAULT 1`); } catch (e) {}
  try { db.run(`ALTER TABLE issues ADD COLUMN produced_item_id INTEGER REFERENCES items(id)`); } catch (e) {}
  try { db.run(`ALTER TABLE factory_production ADD COLUMN product_item_id INTEGER REFERENCES items(id)`); } catch (e) {}
  try { db.run(`ALTER TABLE factory_production ADD COLUMN consumed_items TEXT`); } catch (e) {}
}

function applyTwentiethMigration(db) {
  try { db.run(`ALTER TABLE issues ADD COLUMN produced_item_id INTEGER REFERENCES items(id)`); } catch (e) {}
}

function applyEighthMigration(db) {
  db.run(`
    CREATE TABLE IF NOT EXISTS gate_passes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gate_pass_number TEXT UNIQUE NOT NULL,
      challan_ids TEXT NOT NULL, -- JSON array
      poly_bags INTEGER DEFAULT 0,
      cartons INTEGER DEFAULT 0,
      plastic_bags INTEGER DEFAULT 0,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

function applyNinthMigration(db) {
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_challan_approval', 'false', 'Require admin approval for all challans')");
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_inventory_approval', 'false', 'Require admin approval for stock movements')");
}

function applyTenthMigration(db) {
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_gate_pass_approval', 'false', 'Require admin approval for all gate passes')");
}

function applyEleventhMigration(db) {
  const superAdminPerms = JSON.stringify({ 
    inventory: 'rw', challan: 'rw', reports: 'rw', users: 'rw', settings: 'rw', backup: 'rw', maintenance: 'rw' 
  });
  const adminPerms = JSON.stringify({ 
    inventory: 'rw', challan: 'rw', reports: 'rw', users: 'rw', settings: 'rw', backup: 'rw', maintenance: 'none' 
  });

  // Insert Super Admin role
  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Super Admin', ?)", [superAdminPerms]);
  
  // Update Admin role permissions
  db.run("UPDATE roles SET permissions = ? WHERE name = 'Admin'", [adminPerms]);

  // Update existing 'admin' user to Super Admin role
  db.run(`
    UPDATE users 
    SET role_id = (SELECT id FROM roles WHERE name = 'Super Admin') 
    WHERE username = 'admin' OR username = 'Admin'
  `);
}

function applyTwelfthMigration(db) {
  const hash = bcrypt.hashSync('superadmin', 10);
  db.run(`
    INSERT OR IGNORE INTO users (username, password_hash, full_name, role_id, is_active) 
    SELECT 'superadmin', ?, 'Super Administrator', id, 1 FROM roles WHERE name = 'Super Admin'
  `, [hash]);
}

function applyThirteenthMigration(db) {
  const hash = bcrypt.hashSync('superadmin', 10);
  // Ensure the role exists first (it should from 011)
  const superAdminPerms = JSON.stringify({ 
    inventory: 'rw', challan: 'rw', reports: 'rw', users: 'rw', settings: 'rw', backup: 'rw', maintenance: 'rw' 
  });
  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Super Admin', ?)", [superAdminPerms]);

  // Force update superadmin user
  db.run(`
    UPDATE users 
    SET password_hash = ?, 
        role_id = (SELECT id FROM roles WHERE name = 'Super Admin'),
        is_active = 1
    WHERE username = 'superadmin'
  `, [hash]);

  // Also ensure it exists if UPDATE failed because it didn't exist
  db.run(`
    INSERT OR IGNORE INTO users (username, password_hash, full_name, role_id, is_active) 
    SELECT 'superadmin', ?, 'Super Administrator', id, 1 FROM roles WHERE name = 'Super Admin'
  `, [hash]);
}

function applyFourteenthMigration(db) {
  const superAdminPerms = JSON.stringify({ 
    inventory: 'rw', challan: 'rw', reports: 'rw', users: 'rw', settings: 'rw', backup: 'rw', maintenance: 'rw' 
  });
  const adminPerms = JSON.stringify({ 
    inventory: 'rw', challan: 'rw', reports: 'rw', users: 'rw', settings: 'rw', backup: 'rw', maintenance: 'none' 
  });

  // Ensure roles exist with correct perms
  db.run("UPDATE roles SET permissions = ? WHERE name = 'Super Admin'", [superAdminPerms]);
  db.run("UPDATE roles SET permissions = ? WHERE name = 'Admin'", [adminPerms]);

  // Ensure 'superadmin' user is Super Admin
  db.run(`
    UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'Super Admin')
    WHERE username = 'superadmin'
  `);

  // Ensure 'admin' user is Admin (NOT Super Admin anymore)
  db.run(`
    UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'Admin')
    WHERE username = 'admin' OR username = 'Admin'
  `);
}

function applyFifteenthMigration(db) {
  const monitoringPerms = JSON.stringify({ 
    inventory: 'r', challan: 'r', reports: 'r', users: 'r', settings: 'r', backup: 'none', maintenance: 'none' 
  });
  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Monitoring', ?)", [monitoringPerms]);
}

function applySeventhMigration(db) {
  try { db.run(`ALTER TABLE items ADD COLUMN order_number TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE items ADD COLUMN order_quantity REAL NOT NULL DEFAULT 0`); } catch (e) {}
}

function applySixthMigration(db) {
  db.run(`CREATE TABLE IF NOT EXISTS approvals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    data TEXT NOT NULL,
    requested_by INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED')),
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
}

function applyFifthMigration(db) {
  try { db.run(`ALTER TABLE users ADD COLUMN custom_permissions TEXT`); } catch (e) {}
}

function applyFourthMigration(db) {
  // Create units table
  db.run(`CREATE TABLE IF NOT EXISTS units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Seed default units
  const defaultUnits = ['pcs', 'yards', 'meters', 'kg', 'sets', 'dozen', 'rolls', 'bundles'];
  defaultUnits.forEach(u => db.run("INSERT OR IGNORE INTO units (name) VALUES (?)", [u]));

  // Add currency to items
  try { db.run(`ALTER TABLE items ADD COLUMN currency TEXT NOT NULL DEFAULT 'BDT'`); } catch (e) {}
}

function applyThirdMigration(db) {
  try { db.run(`ALTER TABLE items ADD COLUMN unit_price REAL NOT NULL DEFAULT 0`); } catch (e) {}
}

function applySecondMigration(db) {
  db.run(`CREATE TABLE IF NOT EXISTS buyers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  try { db.run(`ALTER TABLE items ADD COLUMN buyer_name TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE items ADD COLUMN style_name TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE items ADD COLUMN purchase_no TEXT`); } catch (e) {}

  const invPerms = JSON.stringify({ inventory: 'rw', challan: 'none', reports: 'r', users: 'none', settings: 'none', backup: 'none' });
  const chalPerms = JSON.stringify({ inventory: 'none', challan: 'rw', reports: 'r', users: 'none', settings: 'none', backup: 'none' });

  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Inventory', ?)", [invPerms]);
  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Challan', ?)", [chalPerms]);
}


function applyInitialMigration(db) {
  // --- TABLES ---
  db.run(`CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
    permissions TEXT NOT NULL DEFAULT '{}', created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL, full_name TEXT NOT NULL,
    role_id INTEGER NOT NULL REFERENCES roles(id), is_active INTEGER NOT NULL DEFAULT 1,
    last_login DATETIME, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT, is_active INTEGER NOT NULL DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, contact_person TEXT,
    phone TEXT, email TEXT, address TEXT, is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL, category_id INTEGER REFERENCES categories(id),
    size TEXT, color TEXT, unit TEXT NOT NULL DEFAULT 'pcs',
    supplier_id INTEGER REFERENCES suppliers(id), opening_stock REAL NOT NULL DEFAULT 0,
    current_stock REAL NOT NULL DEFAULT 0, min_stock_level REAL NOT NULL DEFAULT 0,
    notes TEXT, is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_items_category ON items(category_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_items_supplier ON items(supplier_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_items_name ON items(name)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_items_code ON items(item_code)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_items_active ON items(is_active)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_items_stock_min ON items(current_stock, min_stock_level)`);

  db.run(`CREATE TABLE IF NOT EXISTS challans (
    id INTEGER PRIMARY KEY AUTOINCREMENT, challan_number TEXT NOT NULL UNIQUE,
    receiver_name TEXT NOT NULL, receiver_contact TEXT, receiver_address TEXT,
    notes TEXT, status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'CANCELLED')),
    created_by INTEGER REFERENCES users(id), cancelled_by INTEGER REFERENCES users(id),
    cancel_reason TEXT, challan_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_challans_number ON challans(challan_number)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_challans_date ON challans(challan_date)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_challans_status ON challans(status)`);

  db.run(`CREATE TABLE IF NOT EXISTS stock_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id),
    type TEXT NOT NULL CHECK(type IN ('IN', 'OUT', 'ADJUSTMENT')),
    quantity REAL NOT NULL, stock_before REAL NOT NULL, stock_after REAL NOT NULL,
    challan_id INTEGER REFERENCES challans(id), reference TEXT, notes TEXT,
    created_by INTEGER REFERENCES users(id), created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_transactions_item ON stock_transactions(item_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_transactions_date ON stock_transactions(created_at)`);

  db.run(`CREATE TABLE IF NOT EXISTS challan_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    challan_id INTEGER NOT NULL REFERENCES challans(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id),
    quantity REAL NOT NULL CHECK(quantity > 0), unit TEXT NOT NULL, notes TEXT
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_challan_items_challan ON challan_items(challan_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_challan_items_item ON challan_items(item_id)`);

  db.run(`CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id),
    action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id INTEGER,
    old_value TEXT, new_value TEXT, ip_address TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_audit_date ON audit_logs(created_at)`);

  db.run(`CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
    value TEXT, description TEXT, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // --- SEED DATA ---
  const adminPerms = JSON.stringify({ inventory: 'rw', challan: 'rw', reports: 'rw', users: 'rw', settings: 'rw', backup: 'rw' });
  const opPerms = JSON.stringify({ inventory: 'rw', challan: 'rw', reports: 'r', users: 'none', settings: 'none', backup: 'none' });

  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Admin', ?)", [adminPerms]);
  db.run("INSERT OR IGNORE INTO roles (name, permissions) VALUES ('Operator', ?)", [opPerms]);

  const hash = bcrypt.hashSync('admin123', 10);
  db.run("INSERT OR IGNORE INTO users (username, password_hash, full_name, role_id) VALUES ('admin', ?, 'System Administrator', 1)", [hash]);

  const cats = ['Buttons', 'Zippers', 'Thread', 'Labels', 'Packaging', 'Elastic', 'Ribbon', 'Hook & Eye', 'Buckle', 'Other'];
  cats.forEach(c => db.run("INSERT OR IGNORE INTO categories (name) VALUES (?)", [c]));

  const settings = [
    ['company_name', 'KA Design Accessories LTD', 'Company name'],
    ['company_address', '', 'Company address'],
    ['company_phone', '', 'Company phone'],
    ['company_email', '', 'Company email'],
    ['challan_prefix', 'KA', 'Challan number prefix'],
    ['low_stock_threshold', '10', 'Low stock threshold'],
    ['auto_backup', 'true', 'Auto backup enabled'],
    ['backup_path', '', 'Backup directory'],
    ['theme', 'dark', 'UI theme'],
    ['public_web_url', '', 'Public Web URL'],
  ];
  settings.forEach(([k, v, d]) => db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES (?, ?, ?)", [k, v, d]));
}

function applySixteenthMigration(db) {
  // 1. Recipients Table
  db.run(`CREATE TABLE IF NOT EXISTS recipients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    type TEXT NOT NULL CHECK(type IN ('FACTORY', 'EMPLOYEE')),
    contact_info TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // 2. Issues Table
  db.run(`CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id TEXT NOT NULL UNIQUE,
    issue_type TEXT NOT NULL CHECK(issue_type IN ('FACTORY', 'EMPLOYEE')),
    recipient_id INTEGER NOT NULL REFERENCES recipients(id),
    recipient_name TEXT NOT NULL,
    issue_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expected_return_date DATETIME,
    remarks TEXT,
    attachment_path TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'PARTIAL', 'RETURNED')),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // 3. Issue Items Table
  db.run(`CREATE TABLE IF NOT EXISTS issue_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id),
    quantity REAL NOT NULL CHECK(quantity > 0),
    returned_quantity REAL NOT NULL DEFAULT 0,
    damage_quantity REAL NOT NULL DEFAULT 0,
    rejected_quantity REAL NOT NULL DEFAULT 0,
    unit TEXT NOT NULL,
    style_no TEXT,
    order_number TEXT,
    purchase_no TEXT,
    notes TEXT
  )`);
  db.run("CREATE INDEX IF NOT EXISTS idx_issue_items_item ON issue_items(item_id)");

  // 4. Returns Table
  db.run(`CREATE TABLE IF NOT EXISTS returns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL REFERENCES issues(id),
    return_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    remarks TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // 5. Return Items Table
  db.run(`CREATE TABLE IF NOT EXISTS return_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    return_id INTEGER NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
    issue_item_id INTEGER NOT NULL REFERENCES issue_items(id),
    returned_quantity REAL NOT NULL DEFAULT 0,
    damage_quantity REAL NOT NULL DEFAULT 0,
    rejected_quantity REAL NOT NULL DEFAULT 0,
    notes TEXT
  )`);

  // 6. Factory Production Table
  db.run(`CREATE TABLE IF NOT EXISTS factory_production (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id INTEGER NOT NULL REFERENCES issues(id),
    product_name TEXT NOT NULL,
    production_quantity REAL NOT NULL DEFAULT 0,
    wastage_quantity REAL NOT NULL DEFAULT 0,
    balance_quantity REAL NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Seed some example recipients
  db.run("INSERT OR IGNORE INTO recipients (name, type) VALUES ('Factory A', 'FACTORY')");
  db.run("INSERT OR IGNORE INTO recipients (name, type) VALUES ('Factory B', 'FACTORY')");
  db.run("INSERT OR IGNORE INTO recipients (name, type) VALUES ('John Doe', 'EMPLOYEE')");
  db.run("INSERT OR IGNORE INTO recipients (name, type) VALUES ('Jane Smith', 'EMPLOYEE')");
}

function applySeventeenthMigration(db) {
  // Add consumed_quantity for factory production reconciliation
  try { db.run(`ALTER TABLE issue_items ADD COLUMN consumed_quantity REAL NOT NULL DEFAULT 0`); } catch (e) {}
  // Add approval fields to returns
  try { db.run(`ALTER TABLE returns ADD COLUMN approved_by INTEGER REFERENCES users(id)`); } catch (e) {}
  try { db.run(`ALTER TABLE returns ADD COLUMN approval_status TEXT DEFAULT 'PENDING'`); } catch (e) {}
  // Issue module settings
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('issue_prefix', 'ISS', 'Issue ID prefix')");
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_return_approval', 'false', 'Require admin approval for returns')");
}

function applyEighteenthMigration(db) {
  try { db.run(`ALTER TABLE approvals ADD COLUMN entity_id INTEGER`); } catch (e) {}
  try { db.run(`ALTER TABLE approvals ADD COLUMN entity_number TEXT`); } catch (e) {}
}

module.exports = { runMigrations };

function applyTwentyThirdMigration(db) {
  // Warehouses Table
  db.run(`CREATE TABLE IF NOT EXISTS warehouses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    address TEXT,
    is_default INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Warehouse Stock Junction Table
  db.run(`CREATE TABLE IF NOT EXISTS warehouse_stock (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    quantity REAL NOT NULL DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(warehouse_id, item_id)
  )`);

  // Seed Default Warehouse
  db.run("INSERT OR IGNORE INTO warehouses (name, code, address, is_default, is_active) VALUES ('Main Warehouse', 'WH-MAIN', 'Main Office', 1, 1)");

  // Get default warehouse ID
  const defaultWh = db.exec("SELECT id FROM warehouses WHERE is_default = 1");
  const whId = (defaultWh.length > 0 && defaultWh[0].values.length > 0) ? defaultWh[0].values[0][0] : 1;

  // Populate warehouse_stock for all existing items with their current_stock
  const items = db.exec("SELECT id, current_stock FROM items");
  if (items.length > 0) {
    db.run("BEGIN TRANSACTION");
    try {
      items[0].values.forEach(row => {
        const [itemId, currentStock] = row;
        db.run("INSERT OR IGNORE INTO warehouse_stock (warehouse_id, item_id, quantity) VALUES (?, ?, ?)", [whId, itemId, currentStock]);
      });
      db.run("COMMIT");
    } catch (e) {
      db.run("ROLLBACK");
      console.error('[DB] Failed to seed warehouse stock:', e);
    }
  }

  // Add barcode column to items
  try { db.run(`ALTER TABLE items ADD COLUMN barcode_data TEXT`); } catch (e) {}

  // Add Settings
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('barcode_format', 'QR', 'Format for generated barcodes (CODE128 or QR)')");
  db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('default_warehouse_id', ?, 'Default warehouse for new stock')", [whId]);
  
  // Migrate existing barcode settings to QR
  try {
    db.run("UPDATE settings SET value = 'QR' WHERE key = 'barcode_format' AND value = 'CODE128'");
  } catch (e) {
    console.error('[DB] Failed to migrate barcode_format settings to QR:', e.message);
  }
}

function applyTwentyFourthMigration(db) {
  // Warehouse Zones
  db.run(`CREATE TABLE IF NOT EXISTS warehouse_zones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    type TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Warehouse Bins
  db.run(`CREATE TABLE IF NOT EXISTS warehouse_bins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    zone_id INTEGER NOT NULL REFERENCES warehouse_zones(id) ON DELETE CASCADE,
    barcode TEXT UNIQUE,
    name TEXT NOT NULL,
    capacity REAL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Bin Stock
  db.run(`CREATE TABLE IF NOT EXISTS bin_stock (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bin_id INTEGER NOT NULL REFERENCES warehouse_bins(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    quantity REAL NOT NULL DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(bin_id, item_id)
  )`);
}

function applyThirtiethMigration(db) {
  // Canonical buyer names mapping
  const CANONICAL_BUYERS = [
    'REGATTA', 'INTERSPORTS', 'REEBOK', 'UMBRO', 'SPORTISIMO',
    'TEXTISS SAS', 'MEXICO DC', 'DARE2B', 'RAW GROUP',
    'PWT BRANDS', 'XCEL BASPOKED LTD',
  ];

  function normalizeBuyerName(input) {
    if (!input || typeof input !== 'string') return input;
    const trimmed = input.trim();
    if (!trimmed) return trimmed;
    const upper = trimmed.toUpperCase();
    const BUYER_ALIASES = { 'SPROTISIMO': 'SPORTISIMO' };
    const exactMatch = CANONICAL_BUYERS.find(b => b === upper);
    if (exactMatch) return exactMatch;
    if (BUYER_ALIASES[upper]) return BUYER_ALIASES[upper];
    const sorted = [...CANONICAL_BUYERS].sort((a, b) => b.length - a.length);
    for (const canonical of sorted) {
      if (upper.startsWith(canonical + ' ') || upper.startsWith(canonical + '-')) {
        return canonical;
      }
    }
    return upper;
  }

  // Step 1: Normalize buyer_name in items table
  try {
    const items = db.exec("SELECT id, buyer_name FROM items WHERE buyer_name IS NOT NULL AND buyer_name != ''");
    if (items.length > 0 && items[0].values.length > 0) {
      const updateStmt = db.prepare('UPDATE items SET buyer_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
      let fixed = 0;
      for (const [id, buyerName] of items[0].values) {
        const normalized = normalizeBuyerName(buyerName);
        if (normalized !== buyerName) {
          updateStmt.run([normalized, id]);
          fixed++;
        }
      }
      updateStmt.free();
      console.log(`[DB] Migration 030: Normalized ${fixed} item buyer names`);
    }
  } catch (e) {
    console.error('[DB] Migration 030: Error normalizing items:', e.message);
  }

  // Step 2: Normalize and deduplicate buyers table
  try {
    const buyers = db.exec('SELECT id, name FROM buyers ORDER BY id');
    if (buyers.length > 0 && buyers[0].values.length > 0) {
      const seen = {}; // normalizedName -> keepId
      let renamed = 0, deleted = 0;
      for (const [id, name] of buyers[0].values) {
        const normalized = normalizeBuyerName(name);
        if (!seen[normalized]) {
          // First occurrence — keep this one, rename if needed
          seen[normalized] = id;
          if (name !== normalized) {
            db.run('UPDATE buyers SET name = ? WHERE id = ?', [normalized, id]);
            renamed++;
          }
        } else {
          // Duplicate — delete it
          db.run('DELETE FROM buyers WHERE id = ?', [id]);
          deleted++;
        }
      }
      console.log(`[DB] Migration 030: Renamed ${renamed} buyers, deleted ${deleted} duplicates`);
    }
  } catch (e) {
    console.error('[DB] Migration 030: Error deduplicating buyers:', e.message);
  }
}

function applyThirtyFirstMigration(db) {
  try {
    db.run(`ALTER TABLE items ADD COLUMN conversion_rate REAL DEFAULT NULL`);
    console.log('[DB] Migration 031: Added conversion_rate column to items table');
  } catch (e) {
    console.error('[DB] Migration 031 error:', e.message);
  }
}

function applyThirtySecondMigration(db) {
  try {
    db.run(`CREATE TABLE IF NOT EXISTS item_price_tiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      quantity REAL NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      currency TEXT DEFAULT 'BDT',
      conversion_rate REAL DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_item_price_tiers_item_id ON item_price_tiers(item_id)`);

    // Add unit_price, currency, conversion_rate to stock_transactions if not present
    try { db.run("ALTER TABLE stock_transactions ADD COLUMN unit_price REAL DEFAULT NULL"); } catch (e) {}
    try { db.run("ALTER TABLE stock_transactions ADD COLUMN currency TEXT DEFAULT 'BDT'"); } catch (e) {}
    try { db.run("ALTER TABLE stock_transactions ADD COLUMN conversion_rate REAL DEFAULT NULL"); } catch (e) {}

    // Backfill existing items where current_stock > 0
    const itemsRes = db.exec("SELECT id, current_stock, unit_price, currency, conversion_rate FROM items WHERE current_stock > 0");
    if (itemsRes.length > 0 && itemsRes[0].values.length > 0) {
      const insertStmt = db.prepare("INSERT INTO item_price_tiers (item_id, quantity, unit_price, currency, conversion_rate) VALUES (?, ?, ?, ?, ?)");
      let count = 0;
      for (const [id, stock, price, curr, conv] of itemsRes[0].values) {
        insertStmt.run([id, stock, price || 0, curr || 'BDT', conv || null]);
        count++;
      }
      insertStmt.free();
      console.log(`[DB] Migration 032: Backfilled ${count} item price tiers`);
    }
  } catch (e) {
    console.error('[DB] Migration 032 error:', e.message);
  }
}

function applyThirtySixthMigration(db) {
  try {
    db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_reissue_approval', 'true', 'Require admin approval for all re-issues')");
  } catch (e) {
    console.error('[DB] Migration 036 error:', e.message);
  }
}

function applyThirtySeventhMigration(db) {
  try {
    db.run("INSERT OR IGNORE INTO settings (key, value, description) VALUES ('require_pi_approval', 'true', 'Require admin approval for all Proforma Invoices (Non-Admins)')");
  } catch (e) {
    console.error('[DB] Migration 037 error:', e.message);
  }
}

function applyThirtyNinthMigration(db) {
  try { db.run(`ALTER TABLE approvals ADD COLUMN approved_by INTEGER REFERENCES users(id)`); } catch (e) {}
  try { db.run(`ALTER TABLE approvals ADD COLUMN approved_by_name TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE approvals ADD COLUMN decided_at DATETIME`); } catch (e) {}
}

function applyFortiethMigration(db) {
  try { db.run(`ALTER TABLE challans ADD COLUMN truck_number TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE challans ADD COLUMN track_number TEXT`); } catch (e) {}
}

function applyFortyFirstMigration(db) {
  try { db.run(`ALTER TABLE items ADD COLUMN is_subcontract INTEGER NOT NULL DEFAULT 0`); } catch (e) {}
  try { db.run(`ALTER TABLE items ADD COLUMN subcontract_role TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE items ADD COLUMN subcontract_client TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE items ADD COLUMN subcontract_ref TEXT`); } catch (e) {}
  try { db.run(`ALTER TABLE proforma_invoices ADD COLUMN is_subcontract INTEGER NOT NULL DEFAULT 0`); } catch (e) {}
  try { db.run(`ALTER TABLE issues ADD COLUMN is_subcontract INTEGER NOT NULL DEFAULT 0`); } catch (e) {}
  try { db.run(`ALTER TABLE challans ADD COLUMN is_subcontract INTEGER NOT NULL DEFAULT 0`); } catch (e) {}
  try { db.run(`ALTER TABLE gate_passes ADD COLUMN is_subcontract INTEGER NOT NULL DEFAULT 0`); } catch (e) {}

  try {
    const rolesRes = db.exec("SELECT id, name, permissions FROM roles WHERE name IN ('Super Admin', 'Admin')");
    if (rolesRes.length > 0 && rolesRes[0].values.length > 0) {
      for (const [id, , permsStr] of rolesRes[0].values) {
        let perms = {};
        try { perms = JSON.parse(permsStr || '{}'); } catch (e) { perms = {}; }
        perms.subcontract = 'rw';
        db.run('UPDATE roles SET permissions = ? WHERE id = ?', [JSON.stringify(perms), id]);
      }
    }
  } catch (e) {}
}

