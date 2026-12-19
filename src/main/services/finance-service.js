const FinanceRepo = require('../database/repositories/finance');
const AuditLogsRepo = require('../database/repositories/audit-logs');
const AuthService = require('./auth-service');
const PdfGenerator = require('../utils/pdf-generator');
const SettingsRepo = require('../database/repositories/settings');
const { numberToCurrencyWords } = require('../utils/number-to-words');
const { isSubcontractPi } = require('../../shared/subcontract-utils');

const FinanceService = {
  async getAll(filters) {
    return await FinanceRepo.getAll(filters);
  },

  async getById(id) {
    return await FinanceRepo.getById(id);
  },

  async getByNumber(piNumber) {
    return await FinanceRepo.getByNumber(piNumber);
  },

  _sanitizePayload(data, userId) {
    if (!data.applicantName || !data.applicantName.trim()) {
      throw new Error('Applicant name is required');
    }

    if (!data.items || data.items.length === 0) {
      throw new Error('Please include at least one item in the Proforma Invoice');
    }

    // Auto calculate totals if not provided or to ensure accuracy
    let totalQty = 0;
    let totalAmt = 0;
    const sanitizedItems = (data.items || []).map((it, idx) => {
      const qty = Number(it.quantity) || 0;
      const rate = Number(it.unitPrice !== undefined ? it.unitPrice : it.unit_price) || 0;
      const lineTotal = Number(it.totalAmount !== undefined ? it.totalAmount : (it.total_amount !== undefined ? it.total_amount : (qty * rate).toFixed(2)));
      const desc = it.itemDescription || it.item_description || it.description || it.name || 'Custom Accessory Item';
      let poStyle = it.poStyleNo || it.po_style_no || '';
      const poVal = it.order_number || it.orderNumber || '';
      const styleVal = it.style_name || it.styleName || '';
      let purchaseVal = it.purchase_no || it.purchaseNo || it.purchase_number || it.purchaseNumber || '';

      if (!purchaseVal && poStyle) {
        const match = poStyle.match(/Purchase(?:\s*No)?\s*[:=]\s*([^\n;]+)/i);
        if (match) purchaseVal = match[1].trim();
      }

      let poStyleClean = poStyle;
      if (poStyleClean && poStyleClean !== '-') {
        poStyleClean = poStyleClean.replace(/\s*\/\s*Purchase(?:\s*No)?\s*[:=]\s*[^\n;]+/i, '').trim();
        if (poVal && !poStyleClean.toLowerCase().includes('po:') && !poStyleClean.includes(poVal)) {
          poStyleClean = `PO: ${poVal} / ` + poStyleClean.replace(/^Style:\s*/i, 'Style: ');
        }
      } else {
        const parts = [];
        if (poVal) parts.push(`PO: ${poVal}`);
        if (styleVal) parts.push(`Style: ${styleVal}`);
        poStyleClean = parts.length > 0 ? parts.join(' / ') : '-';
      }

      let combinedPoStyle = poStyleClean;
      if (purchaseVal && !combinedPoStyle.toLowerCase().includes('purchase')) {
        combinedPoStyle = combinedPoStyle !== '-'
          ? `${combinedPoStyle} / Purchase No: ${purchaseVal}`
          : `Purchase No: ${purchaseVal}`;
      }

      totalQty += qty;
      totalAmt += lineTotal;
      return {
        ...it,
        slNo: it.slNo || it.sl_no || idx + 1,
        sl_no: it.slNo || it.sl_no || idx + 1,
        itemDescription: desc,
        item_description: desc,
        purchaseNo: purchaseVal,
        purchase_no: purchaseVal,
        poStyleNo: poStyleClean,
        po_style_no: combinedPoStyle,
        quantity: qty,
        unit: (it.unit || 'PCS').toUpperCase(),
        unitPrice: rate,
        unit_price: rate,
        totalAmount: lineTotal,
        total_amount: lineTotal,
      };
    });

    totalAmt = Number(totalAmt.toFixed(2));
    const currency = data.currency || 'USD';
    const amountInWords = data.amountInWords || `IN WORDS: ${numberToCurrencyWords(totalAmt, currency)}`;

    let notes = data.notes || '';
    const pNum = (data.purchaseNumber || data.purchaseNo || '').trim();
    if (pNum && !notes.toLowerCase().includes('purchase no')) {
      notes = notes ? `${notes} | Purchase No: ${pNum}` : `Purchase No: ${pNum}`;
    }

    return {
      ...data,
      currency,
      totalQuantity: Number(data.totalQuantity) || totalQty,
      totalAmount: totalAmt,
      amountInWords,
      notes: notes || null,
      createdBy: data.createdBy || data.created_by || userId,
      items: sanitizedItems,
    };
  },

  async create(data) {
    const user = await AuthService.getCurrentUser();
    if (!user || !user.id) {
      throw new Error('Session expired or user not found. Please log in again.');
    }
    const roleName = user?.roleName || user?.role_name || '';
    const isAdmin = roleName === 'Admin' || roleName === 'Super Admin';

    const sanitized = this._sanitizePayload(data, user?.id);

    // Non-admins always require Admin or Super Admin approval to create a new PI
    const isSub = Boolean(sanitized.isSubcontract || sanitized.is_subcontract || /^SC\//i.test(sanitized.piNumber || ''));
    if (!isAdmin && !data._bypassApproval) {
      let piNumber = sanitized.piNumber;
      if (!piNumber || !piNumber.trim()) {
        piNumber = await FinanceRepo.getNextNumber(sanitized.applicantName, { subcontract: isSub });
      }
      sanitized.piNumber = piNumber;

      const ApprovalService = require('./approval-service');
      const approvalRes = await ApprovalService.createRequest('CREATE_PI', {
        ...sanitized,
        requesterName: user?.fullName || user?.full_name || user?.username,
      });

      return {
        success: true,
        pendingApproval: true,
        requestId: approvalRes.requestId,
        piNumber,
      };
    }

    return await this._executeCreate(sanitized);
  },

  async _executeCreate(data) {
    const user = await AuthService.getCurrentUser();
    const sanitized = this._sanitizePayload(data, user?.id);
    const isSub = Boolean(sanitized.isSubcontract || sanitized.is_subcontract || /^SC\//i.test(sanitized.piNumber || ''));

    let piNumber = sanitized.piNumber;
    if (!piNumber || !piNumber.trim()) {
      piNumber = await FinanceRepo.getNextNumber(sanitized.applicantName, { subcontract: isSub });
    } else {
      const existing = await FinanceRepo.getByNumber(piNumber);
      if (existing) {
        piNumber = await FinanceRepo.getNextNumber(sanitized.applicantName, { subcontract: isSub });
      }
    }
    sanitized.piNumber = piNumber;

    const res = await FinanceRepo.create(sanitized);

    await AuditLogsRepo.create({
      userId: user?.id,
      action: 'CREATE',
      entityType: 'proforma_invoice',
      entityId: res.id,
      newValue: { piNumber, applicantName: sanitized.applicantName, totalAmount: sanitized.totalAmount },
    });

    return { success: true, id: res.id, piNumber };
  },

  async update(id, data) {
    const user = await AuthService.getCurrentUser();
    if (!user || !user.id) {
      throw new Error('Session expired or user not found. Please log in again.');
    }
    const old = await FinanceRepo.getById(id);
    if (!old) throw new Error('Proforma Invoice not found');

    // Full content edits (line items) are not allowed once a PI is billed
    if (Array.isArray(data.items) && (old.status === 'BILLED' || old.bill_number)) {
      throw new Error('This Proforma Invoice is already transferred to a Commercial Bill and cannot be edited.');
    }

    // Prevent duplicate PI numbers
    if (data.piNumber !== undefined) {
      const newNum = String(data.piNumber || '').trim();
      if (!newNum) throw new Error('Proforma Invoice Number cannot be empty');
      if (newNum !== old.pi_number) {
        const clash = await FinanceRepo.getByNumber(newNum);
        if (clash && String(clash.id) !== String(id)) {
          throw new Error(`PI Number "${newNum}" is already used by another Proforma Invoice`);
        }
      }
      data = { ...data, piNumber: newNum };
    }

    if (data.billNumber !== undefined) {
      const newBillNum = String(data.billNumber || '').trim();
      if (!newBillNum) throw new Error('Commercial Bill Number cannot be empty');
      data = { ...data, billNumber: newBillNum };
    }

    const roleName = user?.roleName || user?.role_name || '';
    const isAdmin = roleName === 'Admin' || roleName === 'Super Admin';

    // Non-admins always require Admin or Super Admin approval to edit a PI
    if (!isAdmin && !data._bypassApproval) {
      const isMetaOnlyEdit = !Array.isArray(data.items);
      const { _bypassApproval, ...cleanData } = data;
      const approvalPayload = {
        piId: id,
        oldPiNumber: old.pi_number,
        oldBillNumber: old.bill_number || null,
        isBilled: Boolean(old.status === 'BILLED' || old.bill_number),
        isMetaOnlyEdit,
        updateFields: isMetaOnlyEdit ? cleanData : undefined,
        piNumber: cleanData.piNumber !== undefined ? cleanData.piNumber : old.pi_number,
        billNumber: cleanData.billNumber !== undefined ? cleanData.billNumber : (old.bill_number || undefined),
        piDate: cleanData.piDate !== undefined ? cleanData.piDate : old.pi_date,
        billDate: cleanData.billDate !== undefined ? cleanData.billDate : (old.bill_date || undefined),
        recipientId: cleanData.recipientId !== undefined ? cleanData.recipientId : old.recipient_id,
        applicantName: cleanData.applicantName !== undefined ? cleanData.applicantName : old.applicant_name,
        applicantAddress: cleanData.applicantAddress !== undefined ? cleanData.applicantAddress : old.applicant_address,
        beneficiaryName: cleanData.beneficiaryName !== undefined ? cleanData.beneficiaryName : old.beneficiary_name,
        beneficiaryAddress: cleanData.beneficiaryAddress !== undefined ? cleanData.beneficiaryAddress : old.beneficiary_address,
        beneficiaryBin: cleanData.beneficiaryBin !== undefined ? cleanData.beneficiaryBin : old.beneficiary_bin,
        bankDetails: cleanData.bankDetails !== undefined ? cleanData.bankDetails : old.bank_details,
        buyer: cleanData.buyer !== undefined ? cleanData.buyer : old.buyer,
        purchaseNumber: cleanData.purchaseNumber !== undefined ? cleanData.purchaseNumber : (cleanData.purchaseNo !== undefined ? cleanData.purchaseNo : (old.purchase_no || '')),
        purchaseNo: cleanData.purchaseNo !== undefined ? cleanData.purchaseNo : (cleanData.purchaseNumber !== undefined ? cleanData.purchaseNumber : (old.purchase_no || '')),
        currency: cleanData.currency !== undefined ? cleanData.currency : (old.currency || 'USD'),
        currencySymbol: cleanData.currencySymbol !== undefined ? cleanData.currencySymbol : (old.currency_symbol || '$'),
        totalQuantity: cleanData.totalQuantity !== undefined ? Number(cleanData.totalQuantity) : Number(old.total_quantity || 0),
        totalAmount: cleanData.totalAmount !== undefined ? Number(cleanData.totalAmount) : Number(old.total_amount || 0),
        amountInWords: cleanData.amountInWords !== undefined ? cleanData.amountInWords : (old.amount_in_words || ''),
        netWeight: cleanData.netWeight !== undefined ? cleanData.netWeight : (old.net_weight || ''),
        grossWeight: cleanData.grossWeight !== undefined ? cleanData.grossWeight : (old.gross_weight || ''),
        termsConditions: cleanData.termsConditions !== undefined ? cleanData.termsConditions : (old.terms_conditions || ''),
        notes: cleanData.notes !== undefined ? cleanData.notes : (old.notes || null),
        items: Array.isArray(cleanData.items) ? cleanData.items : (old.items || []),
        requesterName: user?.fullName || user?.full_name || user?.username || 'User',
      };

      const ApprovalService = require('./approval-service');
      const approvalRes = await ApprovalService.createRequest('UPDATE_PI', approvalPayload);
      return {
        success: true,
        pendingApproval: true,
        requestId: approvalRes.requestId,
        piNumber: approvalPayload.piNumber,
      };
    }

    return await this._executeUpdate(id, data);
  },

  async _executeUpdate(id, data) {
    const user = await AuthService.getCurrentUser();
    const old = await FinanceRepo.getById(id);
    if (!old) throw new Error('Proforma Invoice not found');

    const { _bypassApproval, _approvalMeta, piId, oldPiNumber, oldBillNumber, isBilled, isMetaOnlyEdit, updateFields, requesterName, ...cleanData } = data || {};
    let targetData = (isMetaOnlyEdit && updateFields) ? { ...updateFields } : cleanData;

    if (Array.isArray(targetData.items) && (old.status === 'BILLED' || old.bill_number)) {
      throw new Error('This Proforma Invoice is already transferred to a Commercial Bill and cannot be edited.');
    }

    if (targetData.piNumber !== undefined) {
      const newNum = String(targetData.piNumber || '').trim();
      if (!newNum) throw new Error('Proforma Invoice Number cannot be empty');
      if (newNum !== old.pi_number) {
        const clash = await FinanceRepo.getByNumber(newNum);
        if (clash && String(clash.id) !== String(id)) {
          throw new Error(`PI Number "${newNum}" is already used by another Proforma Invoice`);
        }
      }
      targetData = { ...targetData, piNumber: newNum };
    }

    await FinanceRepo.update(id, targetData);

    await AuditLogsRepo.create({
      userId: user?.id,
      action: 'UPDATE',
      entityType: 'proforma_invoice',
      entityId: id,
      oldValue: { piNumber: old.pi_number, status: old.status, totalAmount: old.total_amount, itemCount: (old.items || []).length },
      newValue: targetData,
    });

    return { success: true, id, piNumber: targetData.piNumber || old.pi_number };
  },

  async delete(id) {
    const user = await AuthService.getCurrentUser();
    const old = await FinanceRepo.getById(id);
    if (!old) throw new Error('Proforma Invoice not found');

    await FinanceRepo.delete(id);

    await AuditLogsRepo.create({
      userId: user?.id,
      action: 'DELETE',
      entityType: 'proforma_invoice',
      entityId: id,
      oldValue: { piNumber: old.pi_number, applicantName: old.applicant_name },
    });

    return { success: true };
  },

  async getNextNumber(applicantName, options) {
    return await FinanceRepo.getNextNumber(applicantName, options);
  },

  async getNextBillNumber(applicantName, options) {
    return await FinanceRepo.getNextBillNumber(applicantName, options);
  },

  async getUsedChallanIds() {
    return await FinanceRepo.getUsedChallanIds();
  },

  async getPiReconciliation(id) {
    const user = await AuthService.getCurrentUser();
    const targetPi = await FinanceRepo.getById(id).catch(() => null);
    if (user) {
      const isAdmin = ['Admin', 'Super Admin'].includes(user?.roleName) || ['Admin', 'Super Admin'].includes(user?.role_name);
      if (!isAdmin) {
        let perms = {};
        try {
          perms = typeof user.permissions === 'string' ? JSON.parse(user.permissions) : (user.permissions || {});
        } catch (e) {}
        const canSubcontract = Boolean(targetPi && isSubcontractPi(targetPi) && (perms.subcontract === 'rw' || perms.subcontract === true));
        const canReconcile = canSubcontract || perms.finance_reconciliation === 'rw' || perms.finance_reconciliation === true || perms.reconciliation === 'rw' || perms.reconciliation === true || perms.pi_reconciliation === 'rw' || perms.pi_reconciliation === true;
        if (!canReconcile) {
          throw new Error('Access denied: PI Reconciliation is restricted to Admins and assigned users.');
        }
      }
    }
    return await FinanceRepo.getPiReconciliation(id);
  },

  async transferPiToBill(id, customBillNumber = null, customBillDate = null) {
    const user = await AuthService.getCurrentUser();
    const targetPi = await FinanceRepo.getById(id).catch(() => null);
    if (user) {
      const isAdmin = ['Admin', 'Super Admin'].includes(user?.roleName) || ['Admin', 'Super Admin'].includes(user?.role_name);
      if (!isAdmin) {
        let perms = {};
        try {
          perms = typeof user.permissions === 'string' ? JSON.parse(user.permissions) : (user.permissions || {});
        } catch (e) {}
        const canSubcontract = Boolean(targetPi && isSubcontractPi(targetPi) && (perms.subcontract === 'rw' || perms.subcontract === true));
        const canReconcile = canSubcontract || perms.finance_reconciliation === 'rw' || perms.finance_reconciliation === true || perms.reconciliation === 'rw' || perms.reconciliation === true || perms.pi_reconciliation === 'rw' || perms.pi_reconciliation === true;
        if (!canReconcile) {
          throw new Error('Access denied: Bill transfer requires PI Reconciliation permission.');
        }
      }
    }
    const res = await FinanceRepo.transferPiToBill(id, customBillNumber, customBillDate);
    await AuditLogsRepo.create({
      userId: user?.id,
      action: 'UPDATE',
      entityType: 'proforma_invoice',
      entityId: id,
      newValue: { status: 'BILLED', billNumber: res.billNumber, billDate: res.billDate }
    });
    return res;
  },

  async exportPdf(target) {
    let pi;
    if (typeof target === 'object' && target !== null) {
      if (target.id) {
        const dbPi = await FinanceRepo.getById(target.id);
        if (dbPi) {
          pi = {
            ...dbPi,
            ...target,
            items: (target.items && target.items.length > 0) ? target.items : dbPi.items,
            displayItems: target.displayItems || null,
            total_quantity: target.total_quantity !== undefined ? target.total_quantity : dbPi.total_quantity,
            total_amount: target.total_amount !== undefined ? target.total_amount : dbPi.total_amount,
            amount_in_words: target.amount_in_words || dbPi.amount_in_words,
            customColWidths: target.customColWidths || target.colWidths,
            customRowPadding: target.customRowPadding || target.cellPaddingY,
            customRowHeights: target.customRowHeights || target.rowHeights
          };
        } else {
          pi = target;
        }
      } else {
        pi = target;
      }
    } else {
      pi = await FinanceRepo.getById(target);
    }
    if (!pi) throw new Error('Proforma Invoice not found');
    let settings = {};
    try {
      settings = (await SettingsRepo.getAll()) || {};
    } catch (e) {
      settings = {};
    }
    return await PdfGenerator.generateProformaInvoicePdf(pi, settings);
  }
};

module.exports = FinanceService;
