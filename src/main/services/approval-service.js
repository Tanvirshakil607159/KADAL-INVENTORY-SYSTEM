const ApprovalsRepo = require('../database/repositories/approvals');
const AuthService = require('./auth-service');

const ApprovalService = {
  async createRequest(type, data) {
    const user = await AuthService.getCurrentUser();
    if (!user || !user.id) {
      throw new Error('Session expired or user not found. Please log in again.');
    }

    const id = await ApprovalsRepo.create({
      type,
      data,
      requestedBy: user.id
    });
    return { success: true, pendingApproval: true, requestId: id };
  },

  async approve(id, notes) {
    const request = await ApprovalsRepo.getById(id);
    if (!request) throw new Error('Approval request not found');
    if (request.status !== 'PENDING') throw new Error('Request already processed');

    const data = typeof request.data === 'string' ? JSON.parse(request.data) : request.data;
    let result;

    // We need to avoid circular dependencies, so we require services inside the method
    const InventoryService = require('./inventory-service');
    const ChallanService = require('./challan-service');

    try {
      switch (request.type) {
        case 'CREATE_ITEM':
          result = await InventoryService._executeCreate(data, { excludeApprovalId: id });
          break;
        case 'PENDING_ITEM': // Merchandiser creates item, inventory approves -> goes to Admin Approval
          result = await this.createRequest('CREATE_ITEM', data);
          break;
        case 'UPDATE_ITEM': {
          const approver = await AuthService.getCurrentUser();
          const role = approver?.roleName || approver?.role_name || '';
          if (role !== 'Admin' && role !== 'Super Admin') {
            throw new Error('Only Admin or Super Admin can approve Item edit requests.');
          }
          result = await InventoryService._executeUpdate(data.id, data.data);
          result = { ...result, id: data.id };
          break;
        }
        case 'STOCK_MOVEMENT':
          result = await InventoryService._executeStockMovement(data);
          break;
        case 'CREATE_CHALLAN':
          result = await ChallanService._executeCreate(data);
          break;
        case 'CREATE_GATE_PASS':
          const GatePassService = require('./gate-pass-service');
          result = await GatePassService._executeCreate(data, { excludeApprovalId: id });
          break;
        case 'CREATE_REQUISITION':
          const RequisitionService = require('./requisition-service');
          result = await RequisitionService._executeCreate(data);
          break;
        case 'CREATE_ISSUE':
          const IssueService = require('./issue-service');
          result = await IssueService._executeCreate(data);
          break;
        case 'REISSUE_ITEM': {
          const IssueService = require('./issue-service');
          result = await IssueService._executeAddItems(data);
          break;
        }
        case 'CREATE_PI': {
          const approver = await AuthService.getCurrentUser();
          const role = approver?.roleName || approver?.role_name || '';
          if (role !== 'Admin' && role !== 'Super Admin') {
            throw new Error('Only Admin or Super Admin can approve Proforma Invoice requests.');
          }
          const FinanceService = require('./finance-service');
          result = await FinanceService._executeCreate(data);
          break;
        }
        case 'UPDATE_PI': {
          const approver = await AuthService.getCurrentUser();
          const role = approver?.roleName || approver?.role_name || '';
          if (role !== 'Admin' && role !== 'Super Admin') {
            throw new Error('Only Admin or Super Admin can approve Proforma Invoice edit requests.');
          }
          const FinanceService = require('./finance-service');
          const targetPiId = data.piId || data.id;
          if (!targetPiId) throw new Error('Target Proforma Invoice ID missing in approval request');
          result = await FinanceService._executeUpdate(targetPiId, data);
          break;
        }
        default:
          throw new Error('Unknown approval type: ' + request.type);
      }

      await ApprovalsRepo.updateStatus(
        id, 
        'APPROVED', 
        notes, 
        result?.id || null, 
        result?.challanNumber || result?.gatePassNumber || result?.issueId || result?.piNumber || null
      );
      return { success: true, result };
    } catch (err) {
      console.error('[Approval Error]', err);
      throw err;
    }
  },

  async reject(id, notes) {
    const request = await ApprovalsRepo.getById(id);
    if (!request) throw new Error('Approval request not found');
    if (request.status !== 'PENDING') throw new Error('Request already processed');

    const data = typeof request.data === 'string' ? JSON.parse(request.data) : request.data;
    const user = await AuthService.getCurrentUser();

    if (request.type === 'CREATE_PI' || request.type === 'UPDATE_PI' || request.type === 'UPDATE_ITEM') {
      const role = user?.roleName || user?.role_name || '';
      if (role !== 'Admin' && role !== 'Super Admin') {
        throw new Error('Only Admin or Super Admin can reject this request.');
      }
    }

    // Store rejected challans in challan history with CANCELLED status
    if (request.type === 'CREATE_CHALLAN') {
      const ChallansRepo = require('../database/repositories/challans');
      const SettingsRepo = require('../database/repositories/settings');
      const prefix = await SettingsRepo.get('challan_prefix') || 'KA';
      const challanNumber = (await ChallansRepo.getNextNumber(prefix)) + '-REJ';
      try {
        const challanId = await ChallansRepo.create({
          challanNumber,
          receiverName: data.receiverName,
          receiverContact: data.receiverContact,
          receiverAddress: data.receiverAddress,
          notes: `[REJECTED] ${notes || 'No reason provided'}`,
          challanDate: new Date().toISOString(),
          createdBy: request.requested_by,
          items: data.items || [],
        });
        // Mark it as cancelled immediately
        await ChallansRepo.cancel(challanId, user?.id, notes || 'Approval rejected');
      } catch (e) {
        console.error('[Approval Reject] Failed to store rejected challan:', e.message);
      }
    }

    // Store rejected gate passes in GP history
    if (request.type === 'CREATE_GATE_PASS') {
      const GatePassRepo = require('../database/repositories/gate-passes');
      try {
        const gpNumber = (await GatePassRepo.getNextNumber()) + '-REJ';
        await GatePassRepo.create({
          gatePassNumber: gpNumber,
          challanIds: data.challanIds || [],
          polyBags: data.polyBags || 0,
          cartons: data.cartons || 0,
          plasticBags: data.plasticBags || 0,
          createdBy: request.requested_by,
        });
        // Note: Gate passes don't have a cancel mechanism, but the -REJ suffix marks it
      } catch (e) {
        console.error('[Approval Reject] Failed to store rejected gate pass:', e.message);
      }
    }

    await ApprovalsRepo.updateStatus(id, 'REJECTED', notes);
    return { success: true };
  }
};

module.exports = ApprovalService;
