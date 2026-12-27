const ExcelJS = require('exceljs');
const { dialog } = require('electron');
const https = require('https');
const http = require('http');
const ItemsRepo = require('../database/repositories/items');
const InventoryService = require('./inventory-service');
const CategoriesRepo = require('../database/repositories/categories');
const SuppliersRepo = require('../database/repositories/suppliers');
const BuyersRepo = require('../database/repositories/buyers');
const StockTransactionsRepo = require('../database/repositories/stock-transactions');
const AuthService = require('./auth-service');
const { normalizeBuyerName } = require('../utils/buyer-normalizer');

// Known header aliases for smart column mapping
const HEADER_MAP = {
  name: ['name', 'item name', 'item_name', 'product', 'product name', 'description', 'item'],
  category: ['category', 'category name', 'cat', 'group', 'type'],
  size: ['size', 'dimension', 'dimensions'],
  color: ['color', 'colour', 'clr'],
  unit: ['unit', 'uom', 'unit of measure', 'measurement'],
  supplier: ['supplier', 'supplier name', 'vendor', 'vendor name'],
  buyerName: ['buyer', 'buyer name', 'buyer_name', 'customer'],
  styleName: ['style', 'style name', 'style_name', 'style no', 'style no.'],
  purchaseNo: ['purchase no', 'purchase_no', 'po', 'po no', 'po number', 'purchase order', 'purchase no.'],
  openingStock: ['stock', 'opening stock', 'opening_stock', 'qty', 'quantity', 'current stock', 'balance'],
  minStockLevel: ['min stock', 'min_stock', 'min level', 'minimum', 'min_stock_level', 'reorder', 'min stock level'],
  unitPrice: ['unit price', 'unit_price', 'price', 'cost', 'rate', 'value'],
  orderNumber: ['order number', 'order_number', 'order no', 'order no.'],
  orderQuantity: ['order quantity', 'order qty', 'order_quantity', 'order_qty', 'booking qty', 'booking_qty'],
  currency: ['currency', 'cr', 'money', 'cur'],
  conversionRate: ['conversion rate', 'conversion_rate', 'exchange rate', 'bdt rate', 'conversion', 'bdt/usd', 'rate bdt'],
  notes: ['notes', 'note', 'remark', 'remarks', 'comment', 'comments'],
};

// Text of a spreadsheet cell: plain value, formatted (rich) text, link or formula result
function cellText(val) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'object') {
    if (Array.isArray(val.richText)) return val.richText.map(r => r.text).join('').trim();
    if (val.result !== undefined && val.result !== null) return cellText(val.result);
    if (val.text !== undefined) return cellText(val.text);
    return '';
  }
  return String(val).trim();
}

function matchHeader(header) {
  const h = (header || '').toString().toLowerCase().trim();
  for (const [field, aliases] of Object.entries(HEADER_MAP)) {
    if (aliases.includes(h)) return field;
  }
  return null;
}

// Spreadsheet numbers may be typed as text ("1,200", " 12.5 ", "৳ 1,250.50"). Keep decimals and
// thousands separators instead of truncating them (parseInt("1,200") === 1).
function parseSheetNumber(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return isFinite(value) ? value : 0;
  const cleaned = String(value).replace(/,/g, '').replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  return isFinite(n) ? n : 0;
}

const ImportService = {
  async selectExcelFile() {
    const result = await dialog.showOpenDialog({
      title: 'Select Excel File',
      filters: [{ name: 'Excel Files', extensions: ['xlsx', 'csv'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  },

  async parseExcelFile(filePath) {
    const workbook = new ExcelJS.Workbook();
    const extension = String(filePath).toLowerCase().split('.').pop();
    if (extension === 'xls') {
      throw new Error('Old Excel files (.xls) cannot be read. Open the file in Excel, save it as .xlsx and import that.');
    }
    if (extension === 'csv') {
      await workbook.csv.readFile(filePath);
    } else {
      await workbook.xlsx.readFile(filePath);
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet || worksheet.rowCount < 2) throw new Error('Empty or invalid spreadsheet');

    return this._parseWorksheet(worksheet);
  },

  async parseGoogleSheet(url) {
    // Convert Google Sheet URL to CSV export URL
    const csvUrl = this._getGoogleSheetCsvUrl(url);
    const csvData = await this._fetchUrl(csvUrl);

    const workbook = new ExcelJS.Workbook();
    // Parse CSV from buffer
    const stream = require('stream');
    const readable = new stream.Readable();
    readable.push(csvData);
    readable.push(null);
    await workbook.csv.read(readable);

    const worksheet = workbook.worksheets[0];
    if (!worksheet || worksheet.rowCount < 2) throw new Error('Empty or invalid sheet');

    return this._parseWorksheet(worksheet);
  },

  _parseWorksheet(worksheet) {
    // Extract headers from first row
    const headerRow = worksheet.getRow(1);
    const headers = [];
    const columnMap = {};

    headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const rawHeader = cellText(cell.value);
      const mapped = matchHeader(rawHeader);
      headers.push({ col: colNumber, raw: rawHeader, mapped });
      if (mapped) columnMap[mapped] = colNumber;
    });

    if (!columnMap.name) {
      throw new Error('Could not find an "Item Name" column. Please ensure your sheet has a column named "Name", "Item Name", or "Product".');
    }

    // Parse data rows and merge duplicates
    const rowsMap = new Map();

    for (let i = 2; i <= worksheet.rowCount; i++) {
      const row = worksheet.getRow(i);
      const getValue = (field) => {
        const col = columnMap[field];
        if (!col) return '';
        return cellText(row.getCell(col).value);
      };

      const name = getValue('name');
      if (!name) continue; // Skip empty rows

      const category = getValue('category');
      const styleName = getValue('styleName');
      const purchaseNo = getValue('purchaseNo');
      const orderNumber = getValue('orderNumber');
      const size = getValue('size');
      const color = getValue('color');

      const key = `${name.toLowerCase()}|${category.toLowerCase()}|${styleName.toLowerCase()}|${purchaseNo.toLowerCase()}|${orderNumber.toLowerCase()}|${size.toLowerCase()}|${color.toLowerCase()}`;

      const openingStock = parseSheetNumber(getValue('openingStock'));

      if (rowsMap.has(key)) {
        const existing = rowsMap.get(key);
        existing.openingStock += openingStock;
        // Optionally merge notes or sizes if needed, but the request only specified summing the quantity
      } else {
        rowsMap.set(key, {
          name,
          category,
          size,
          color,
          unit: getValue('unit') || '',
          supplier: getValue('supplier'),
          buyerName: getValue('buyerName'),
          styleName,
          purchaseNo,
          orderNumber,
          orderQuantity: parseSheetNumber(getValue('orderQuantity')),
          unitPrice: parseSheetNumber(getValue('unitPrice')),
          currency: getValue('currency').toUpperCase() || '',
          conversionRate: parseSheetNumber(getValue('conversionRate')) || null,
          openingStock,
          minStockLevel: parseSheetNumber(getValue('minStockLevel')),
          notes: getValue('notes'),
        });
      }
    }

    const rows = Array.from(rowsMap.values());

    return { headers, columnMap, rows, totalRows: rows.length };
  },

  async importItems(rows) {
    let imported = 0;
    let skipped = 0;
    const errors = [];

    // Pre-cache categories, suppliers, buyers to make bulk import fast and efficient
    const cats = await CategoriesRepo.getAll();
    const supps = await SuppliersRepo.getAll();
    const buyers = await BuyersRepo.getAll();

    for (const row of rows) {
      try {
        // Check if identical item already exists in database
        const existingItem = await ItemsRepo.findMatchingItem({
          name: row.name,
          size: row.size,
          color: row.color,
          styleName: row.styleName,
          orderNumber: row.orderNumber,
          purchaseNo: row.purchaseNo,
        });

        if (existingItem) {
          skipped++;
          errors.push(`Row "${row.name} (${row.size || 'N/A'}, ${row.color || 'N/A'})": Already exists in inventory (${existingItem.item_code})`);
          continue;
        }

        // Auto-create category if specified and doesn't exist
        let categoryId = null;
        if (row.category) {
          const existing = cats.find(c => c.name.toLowerCase() === row.category.toLowerCase());
          if (existing) {
            categoryId = existing.id;
          } else {
            const r = await CategoriesRepo.create({ name: row.category });
            categoryId = r.lastInsertRowid || r?.id || r;
            cats.push({ id: categoryId, name: row.category });
          }
        }

        // Auto-create supplier if specified and doesn't exist
        let supplierId = null;
        if (row.supplier) {
          const existing = supps.find(s => s.name.toLowerCase() === row.supplier.toLowerCase());
          if (existing) {
            supplierId = existing.id;
          } else {
            const r = await SuppliersRepo.create({ name: row.supplier });
            supplierId = r.lastInsertRowid || r?.id || r;
            supps.push({ id: supplierId, name: row.supplier });
          }
        }

        // Normalize and auto-create buyer if specified and doesn't exist
        if (row.buyerName) {
          row.buyerName = normalizeBuyerName(row.buyerName);
          const existing = buyers.find(b => b.name.toUpperCase() === row.buyerName.toUpperCase());
          if (!existing) {
            const newBuyer = await BuyersRepo.create({ name: row.buyerName });
            buyers.push({ id: newBuyer?.id || newBuyer, name: row.buyerName });
          }
        }

        // Create item using InventoryService to ensure transactions are tracked
        const res = await InventoryService._executeCreate({
          name: row.name,
          categoryId,
          size: row.size || null,
          color: row.color || null,
          unit: row.unit || 'pcs',
          supplierId,
          openingStock: row.openingStock || 0,
          minStockLevel: row.minStockLevel || 0,
          notes: row.notes || 'Imported from spreadsheet',
          buyerName: row.buyerName || null,
          styleName: row.styleName || null,
          purchaseNo: row.purchaseNo || null,
          orderNumber: row.orderNumber || null,
          orderQuantity: row.orderQuantity || 0,
          unitPrice: row.unitPrice || 0,
          currency: row.currency || 'BDT',
          conversionRate: row.conversionRate ? Number(row.conversionRate) : null,
        });

        if (!res.success) throw new Error(res.error || 'Failed to create item');
        imported++;
      } catch (e) {
        skipped++;
        errors.push(`Row "${row.name}": ${e.message}`);
      }
    }

    return { imported, skipped, errors };
  },

  async importProductionItems(rows) {
    // Tag each row as PRODUCTION type before importing
    const productionRows = rows.map(row => ({ ...row, sourceType: 'PRODUCTION' }));

    let imported = 0;
    let skipped = 0;
    const errors = [];

    const cats = await CategoriesRepo.getAll();
    const buyers = await BuyersRepo.getAll();

    for (const row of productionRows) {
      try {
        // Check if identical item already exists in database
        const existingItem = await ItemsRepo.findMatchingItem({
          name: row.name,
          size: row.size,
          color: row.color,
          styleName: row.styleName,
          orderNumber: row.orderNumber,
          purchaseNo: row.purchaseNo,
        });

        if (existingItem) {
          skipped++;
          errors.push(`Row "${row.name} (${row.size || 'N/A'}, ${row.color || 'N/A'})": Already exists in inventory (${existingItem.item_code})`);
          continue;
        }

        // Auto-create category if specified and doesn't exist
        let categoryId = null;
        if (row.category) {
          const existing = cats.find(c => c.name.toLowerCase() === row.category.toLowerCase());
          if (existing) {
            categoryId = existing.id;
          } else {
            const r = await CategoriesRepo.create({ name: row.category });
            categoryId = r.lastInsertRowid || r?.id || r;
            cats.push({ id: categoryId, name: row.category });
          }
        }

        // Normalize and auto-create buyer if specified and doesn't exist
        if (row.buyerName) {
          row.buyerName = normalizeBuyerName(row.buyerName);
          const existing = buyers.find(b => b.name.toUpperCase() === row.buyerName.toUpperCase());
          if (!existing) {
            const newBuyer = await BuyersRepo.create({ name: row.buyerName });
            buyers.push({ id: newBuyer?.id || newBuyer, name: row.buyerName });
          }
        }

        // Create item using InventoryService with PRODUCTION source type
        const res = await InventoryService._executeCreate({
          name: row.name,
          categoryId,
          size: row.size || null,
          color: row.color || null,
          unit: row.unit || 'pcs',
          supplierId: null,
          openingStock: row.openingStock || 0,
          minStockLevel: row.minStockLevel || 0,
          notes: row.notes || 'Imported from Production template',
          buyerName: row.buyerName || null,
          styleName: row.styleName || null,
          purchaseNo: row.purchaseNo || null,
          orderNumber: row.orderNumber || null,
          orderQuantity: row.orderQuantity || 0,
          unitPrice: row.unitPrice || 0,
          currency: row.currency || 'BDT',
          conversionRate: row.conversionRate ? Number(row.conversionRate) : null,
          sourceType: 'PRODUCTION',
        });

        if (!res.success) throw new Error(res.error || 'Failed to create item');
        imported++;
      } catch (e) {
        skipped++;
        errors.push(`Row "${row.name}": ${e.message}`);
      }
    }

    return { imported, skipped, errors };
  },

  _getGoogleSheetCsvUrl(url) {
    // Handle various Google Sheet URL formats
    // Format: https://docs.google.com/spreadsheets/d/SHEET_ID/edit...
    // Convert to: https://docs.google.com/spreadsheets/d/SHEET_ID/export?format=csv
    const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (!match) throw new Error('Invalid Google Sheet URL. Use the link from your browser address bar.');
    const sheetId = match[1];

    // Check for gid parameter for specific tab
    const gidMatch = url.match(/gid=(\d+)/);
    const gid = gidMatch ? gidMatch[1] : '0';

    return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;
  },

  _fetchUrl(url) {
    return new Promise((resolve, reject) => {
      const client = url.startsWith('https') ? https : http;
      const request = (reqUrl) => {
        client.get(reqUrl, { headers: { 'User-Agent': 'KADAL-Inventory/1.0' } }, (res) => {
          // Follow redirects
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            request(res.headers.location);
            return;
          }
          if (res.statusCode !== 200) {
            reject(new Error(`Failed to fetch sheet (HTTP ${res.statusCode}). Make sure the sheet is publicly accessible (Share → Anyone with the link).`));
            return;
          }
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
          res.on('error', reject);
        }).on('error', reject);
      };
      request(url);
    });
  },
  async downloadTemplate() {
    const result = await dialog.showSaveDialog({
      title: 'Save Template File',
      defaultPath: 'inventory_import_template.xlsx',
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }],
    });
    if (result.canceled || !result.filePath) return false;

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Template');

    worksheet.columns = [
      { header: 'Item Name', key: 'name', width: 25 },
      { header: 'Category', key: 'category', width: 15 },
      { header: 'Size', key: 'size', width: 10 },
      { header: 'Color', key: 'color', width: 10 },
      { header: 'Unit', key: 'unit', width: 10 },
      { header: 'Supplier', key: 'supplier', width: 20 },
      { header: 'Buyer Name', key: 'buyerName', width: 20 },
      { header: 'Style Name', key: 'styleName', width: 15 },
      { header: 'Purchase No', key: 'purchaseNo', width: 15 },
      { header: 'Order Number', key: 'orderNumber', width: 15 },
      { header: 'Order Quantity', key: 'orderQuantity', width: 15 },
      { header: 'Unit Price', key: 'unitPrice', width: 15 },
      { header: 'Currency', key: 'currency', width: 10 },
      { header: 'Conversion Rate', key: 'conversionRate', width: 16 },
      { header: 'Opening Stock', key: 'openingStock', width: 15 },
      { header: 'Min Stock Level', key: 'minStockLevel', width: 15 },
      { header: 'Notes', key: 'notes', width: 30 }
    ];

    worksheet.addRow({
      name: 'Cotton Yarn 50s',
      category: 'Yarn',
      size: '50s',
      color: 'White',
      unit: 'lbs',
      supplier: 'ABC Textiles',
      buyerName: 'Target',
      styleName: 'SUMMER-26',
      purchaseNo: 'PO-98765',
      orderNumber: 'ORD-54321',
      orderQuantity: 1000,
      unitPrice: 5.50,
      currency: 'USD',
      conversionRate: 120,
      openingStock: 500,
      minStockLevel: 100,
      notes: 'Prime quality yarn'
    });

    worksheet.getRow(1).font = { bold: true };

    await workbook.xlsx.writeFile(result.filePath);
    return true;
  },

  async downloadProductionTemplate() {
    const result = await dialog.showSaveDialog({
      title: 'Save Production Item Template',
      defaultPath: 'production_item_import_template.xlsx',
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }],
    });
    if (result.canceled || !result.filePath) return false;

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Production Items');

    worksheet.columns = [
      { header: 'Item Name', key: 'name', width: 30 },
      { header: 'Category', key: 'category', width: 18 },
      { header: 'Size', key: 'size', width: 12 },
      { header: 'Color', key: 'color', width: 15 },
      { header: 'Unit', key: 'unit', width: 10 },
      { header: 'Buyer Name', key: 'buyerName', width: 20 },
      { header: 'Style Name', key: 'styleName', width: 15 },
      { header: 'Purchase No', key: 'purchaseNo', width: 15 },
      { header: 'Order Number', key: 'orderNumber', width: 15 },
      { header: 'Order Quantity', key: 'orderQuantity', width: 15 },
      { header: 'Unit Price', key: 'unitPrice', width: 15 },
      { header: 'Currency', key: 'currency', width: 10 },
      { header: 'Conversion Rate', key: 'conversionRate', width: 16 },
      { header: 'Opening Stock', key: 'openingStock', width: 15 },
      { header: 'Min Stock Level', key: 'minStockLevel', width: 15 },
      { header: 'Notes', key: 'notes', width: 30 }
    ];

    // Header styling
    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E7D32' } };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.height = 22;

    // Add sample rows
    const sampleRows = [
      {
        name: 'Mens Jacket (Style RMB052)',
        category: 'Finished Garments',
        size: 'M',
        color: 'Navy Blue',
        unit: 'pcs',
        buyerName: 'Regatta',
        styleName: 'RMB052',
        purchaseNo: '#01117/2026',
        orderNumber: '00030618',
        orderQuantity: 5000,
        unitPrice: 12.50,
        currency: 'USD',
        openingStock: 0,
        minStockLevel: 0,
        notes: 'Factory produced item'
      },
      {
        name: 'Ladies T-Shirt (Style TS-445)',
        category: 'Finished Garments',
        size: 'L',
        color: 'White/Red',
        unit: 'pcs',
        buyerName: 'Target',
        styleName: 'TS-445',
        purchaseNo: 'PO-20260801',
        orderNumber: '00045210',
        orderQuantity: 8000,
        unitPrice: 8.75,
        currency: 'USD',
        openingStock: 500,
        minStockLevel: 100,
        notes: 'Initial batch completed'
      },
      {
        name: 'Kids Polo Shirt (Style KP-112)',
        category: 'Finished Garments',
        size: 'S',
        color: 'Green/White',
        unit: 'pcs',
        buyerName: 'H&M',
        styleName: 'KP-112',
        purchaseNo: 'PO-20260715',
        orderNumber: '00038900',
        orderQuantity: 10000,
        unitPrice: 6.25,
        currency: 'USD',
        openingStock: 0,
        minStockLevel: 0,
        notes: 'Production pending'
      },
    ];

    sampleRows.forEach(row => worksheet.addRow(row));

    // Style data rows with alternating colors
    for (let i = 2; i <= worksheet.rowCount; i++) {
      const row = worksheet.getRow(i);
      row.alignment = { vertical: 'middle' };
      if (i % 2 === 0) {
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F8E9' } };
      }
    }

    // Add instruction sheet
    const instrSheet = workbook.addWorksheet('Instructions');
    instrSheet.getColumn(1).width = 50;
    instrSheet.getColumn(2).width = 60;

    const instructions = [
      ['PRODUCTION ITEM IMPORT TEMPLATE', ''],
      ['', ''],
      ['Column', 'Description'],
      ['Item Name *', 'Name of the produced/finished item (REQUIRED)'],
      ['Category', 'Category name (auto-created if not exists). e.g., Finished Garments'],
      ['Size', 'Size of the product (S, M, L, XL, etc.)'],
      ['Color', 'Color description'],
      ['Unit', 'Unit of measurement (pcs, dozen, etc.). Default: pcs'],
      ['Buyer Name', 'Buyer/Customer name (auto-created if not exists)'],
      ['Style Name', 'Style reference number'],
      ['Purchase No', 'Purchase order number'],
      ['Order Number', 'Order/Booking reference number'],
      ['Order Quantity', 'Total ordered quantity'],
      ['Unit Price', 'Price per unit'],
      ['Currency', 'BDT or USD. Default: BDT'],
      ['Conversion Rate', 'BDT for 1 USD. Fill in when the currency is USD'],
      ['Opening Stock', 'Initial stock quantity on hand. Default: 0'],
      ['Min Stock Level', 'Minimum stock alert level. Default: 0'],
      ['Notes', 'Any additional notes or remarks'],
      ['', ''],
      ['IMPORTANT NOTES:', ''],
      ['1. Only "Item Name" is required.', 'All other columns are optional.'],
      ['2. Duplicate rows with same Name+Category+Style+PO+Order+Size+Color', 'will be merged and quantities summed.'],
      ['3. Items will be created as PRODUCTION type.', 'They will appear under Factory Produce in the system.'],
      ['4. Delete these sample rows before importing.', 'Keep only the header row and your data.'],
    ];

    instructions.forEach((row, idx) => {
      const r = instrSheet.addRow(row);
      if (idx === 0) {
        r.font = { bold: true, size: 14 };
      } else if (idx === 2) {
        r.font = { bold: true };
        r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5E9' } };
      } else if (idx >= 20) {
        r.font = { bold: true, color: { argb: 'FFD32F2F' } };
      }
    });

    await workbook.xlsx.writeFile(result.filePath);
    return true;
  },
};

module.exports = ImportService;

