const GatePassRepo = require('../database/repositories/gate-passes');
const ChallansRepo = require('../database/repositories/challans');
const AuthService = require('./auth-service');
const PdfGenerator = require('../utils/pdf-generator');

const GatePassService = {
  async getAll(filters) {
    return await GatePassRepo.getAll(filters);
  },

  async getById(id) {
    const gp = await GatePassRepo.getById(id);
    if (gp) {
      const challanIds = typeof gp.challan_ids === 'string' ? JSON.parse(gp.challan_ids) : gp.challan_ids;
      // A challan may have been deleted since; the gate pass must still open with the others
      const challans = await Promise.all((challanIds || []).map(cid => ChallansRepo.getById(cid).catch(() => null)));
      gp.challans = challans.filter(Boolean);
    }
    return gp;
  },

  async create(data) {
    const user = await AuthService.getCurrentUser();
    const isAdmin = ['Admin', 'Super Admin'].includes(user?.roleName) || ['Admin', 'Super Admin'].includes(user?.role_name);
    if (!isAdmin) {
      const SettingsRepo = require('../database/repositories/settings');
      const requireAll = await SettingsRepo.get('require_gate_pass_approval') === 'true';
      if (requireAll) {
        const ApprovalService = require('./approval-service');
        return await ApprovalService.createRequest('CREATE_GATE_PASS', data);
      }
    }
    return await this._executeCreate(data);
  },

  async _executeCreate(data, options = {}) {
    const user = await AuthService.getCurrentUser();

    // Validate: each challan can only be gate-passed once
    // When called from approval flow, exclude the approval's own challan IDs
    const usedIds = await GatePassRepo.getUsedChallanIds(options.excludeApprovalId || null);
    const duplicates = (data.challanIds || []).filter(id => usedIds.includes(Number(id)));
    if (duplicates.length > 0) {
      throw new Error(`Challan(s) already included in a Gate Pass: IDs ${duplicates.join(', ')}`);
    }

    let gatePassId;
    let gatePassNumber;
    let attempts = 0;
    const isSub = Boolean(data?.isSubcontract || data?.is_subcontract);
    const gpPrefix = isSub ? 'SC-GP' : 'GP';
    
    while (attempts < 5) {
      gatePassNumber = await GatePassRepo.getNextNumber(gpPrefix);
      try {
        gatePassId = await GatePassRepo.create({
          gatePassNumber,
          challanIds: data.challanIds,
          polyBags: data.polyBags,
          cartons: data.cartons,
          plasticBags: data.plasticBags,
          createdBy: user?.id
        });
        break; // Success
      } catch (err) {
        if (/already exists|duplicate key/i.test(err.message) && attempts < 4) {
          attempts++;
          console.warn(`[GatePassService] Gate Pass number collision: "${gatePassNumber}" taken. Retrying (${attempts}/5)...`);
          continue;
        }
        throw err;
      }
    }

    return { success: true, id: gatePassId, gatePassNumber };
  },

  async getNextNumber(options = {}) {
    return await GatePassRepo.getNextNumber(options?.subcontract ? 'SC-GP' : 'GP');
  },

  async exportPdf(id) {
    const gp = await this.getById(id);
    if (!gp) throw new Error('Gate Pass not found');
    const SettingsRepo = require('../database/repositories/settings');
    const settings = await SettingsRepo.getAll();
    return await PdfGenerator.generateGatePassPdf(gp, settings);
  }
};

module.exports = GatePassService;
