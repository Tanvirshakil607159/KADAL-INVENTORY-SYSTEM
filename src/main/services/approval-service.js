const ApprovalsRepo = require('../database/repositories/approvals');
const AuditLogsRepo = require('../database/repositories/audit-logs');
const AuthService = require('./auth-service');

/**
 * Same rule as the screens: Admin and Super Admin decide requests. A new item from a merchandiser
 * (PENDING_ITEM) is first processed on the Pending Items page by the inventory team.
 */
function assertCanDecide(user, request) {
  if (!user) throw new Error('Session expired. Please log in again.');
  const role = user.roleName || user.role_name || '';
  if (role === 'Admin' || role === 'Super Admin') return;
  if (request.type === 'PENDING_ITEM' && role !== 'Merchandiser') return;
  throw new Error('Only Admin or Super Admin can decide approval requests.');
}

const ApprovalService = {
  /** Edit the details of a waiting request before deciding it. */
  async updateData(id, data) {
    const request = await ApprovalsRepo.getById(id);
    if (!request) throw new Error('Approval request not found');
    if (request.status !== 'PENDING') throw new Error('Request already processed');
    assertCanDecide(AuthService.getCurrentUser(), request);
    return await ApprovalsRepo.updateData(id, data);
  },

  async createRequest(type, data, options = {}) {
    const user = await AuthService.getCurrentUser();
    if (!user || !user.id) {
      throw new Error('Session expired or user not found. Please log in again.');
    }

    const requestedById = options.requestedBy || user.id;
    const baseData = (data && typeof data === 'object') ? { ...data } : {};
    const prevMeta = baseData._approvalMeta || {};
    baseData._approvalMeta = {
      ...prevMeta,
      requestedById: prevMeta.requestedById || requestedById,
      requestedByName: prevMeta.requestedByName || options.requestedByName || user.fullName || user.full_name || user.username || null,
      requestedByRole: prevMeta.requestedByRole || user.roleName || user.role_name || null,
      requestedAt: prevMeta.requestedAt || new Date().toISOString(),
      ...(options.extraMeta || {}),
    };

    const id = await ApprovalsRepo.create({
      type,
      data: baseData,
      requestedBy: requestedById
    });
    return { success: true, pendingApproval: true, requestId: id };
  },

  async approve(id, notes) {
    const request = await ApprovalsRepo.getById(id);
    if (!request) throw new Error('Approval request not found');
    if (request.status !== 'PENDING') throw new Error('Request already processed');

    const data = typeof request.data === 'string' ? JSON.parse(request.data) : request.data;
    assertCanDecide(await AuthService.getCurrentUser(), request);
    let result;
    let executed = false;

    // Take the request before doing the work: a double click or a second admin finds it already
    // processed. If the work fails, the request goes back to PENDING below.
    const claimed = await ApprovalsRepo.changeStatusFrom(id, 'PENDING', 'APPROVED');
    if (!claimed) throw new Error('Request already processed');

    // We need to avoid circular dependencies, so we require services inside the method
    const InventoryService = require('./inventory-service');
    const ChallanService = require('./challan-service');

    try {
      switch (request.type) {
        case 'CREATE_ITEM':
          result = await InventoryService._executeCreate(data, { excludeApprovalId: id });
          break;
        case 'PENDING_ITEM': { // Merchandiser creates item, inventory approves -> goes to Admin Approval
          const invUser = await AuthService.getCurrentUser();
          result = await this.createRequest('CREATE_ITEM', data, {
            requestedBy: request.requested_by,
            requestedByName: request.requester_name,
            extraMeta: {
              inventoryProcessedById: invUser?.id || null,
              inventoryProcessedByName: invUser?.fullName || invUser?.full_name || invUser?.username || null,
              inventoryProcessedAt: new Date().toISOString(),
            },
          });
          break;
        }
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
          result = await IssueService._executeCreate(data, { excludeApprovalId: id });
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
      executed = true;

      const actingUser = await AuthService.getCurrentUser();
      const approvedBy = actingUser?.id || null;
      const approvedByName = actingUser?.fullName || actingUser?.full_name || actingUser?.username || null;
      const approvedByRole = actingUser?.roleName || actingUser?.role_name || null;
      const decidedAt = new Date().toISOString();
      const entityId = result?.id || null;
      const entityNumber = result?.challanNumber || result?.gatePassNumber || result?.issueId || result?.piNumber || result?.requisitionNo || null;

      await ApprovalsRepo.updateStatus(
        id, 
        'APPROVED', 
        notes, 
        entityId, 
        entityNumber,
        {
          approvedBy,
          approvedByName,
          approvedByRole,
          decidedAt,
          currentData: data,
        }
      );

      await AuditLogsRepo.create({
        userId: approvedBy,
        action: 'APPROVE_REQUEST',
        entityType: 'approval',
        entityId: id,
        newValue: {
          requestId: id,
          type: request.type,
          status: 'APPROVED',
          requestedBy: request.requested_by,
          requesterName: request.requester_name || data?._approvalMeta?.requestedByName || null,
          approvedBy,
          approverName: approvedByName,
          approverRole: approvedByRole,
          entityId,
          entityNumber,
          notes: notes || null,
          decidedAt,
        },
      });

      return { success: true, result };
    } catch (err) {
      console.error('[Approval Error]', err);
      // The challan/item/etc. exists and only saving the approver's details failed: keep it APPROVED
      if (executed) return { success: true, result, warning: err.message };
      try {
        await ApprovalsRepo.changeStatusFrom(id, 'APPROVED', 'PENDING');
      } catch (revertErr) {
        console.error('[Approval Error] Could not reopen request', id, revertErr.message);
      }
      throw err;
    }
  },

  async reject(id, notes) {
    const request = await ApprovalsRepo.getById(id);
    if (!request) throw new Error('Approval request not found');
    if (request.status !== 'PENDING') throw new Error('Request already processed');

    const data = typeof request.data === 'string' ? JSON.parse(request.data) : request.data;
    const user = await AuthService.getCurrentUser();
    assertCanDecide(user, request);

    // Only one person can decide a request
    const claimed = await ApprovalsRepo.changeStatusFrom(id, 'PENDING', 'REJECTED');
    if (!claimed) throw new Error('Request already processed');

    // Store rejected challans in challan history with CANCELLED status
    if (request.type === 'CREATE_CHALLAN') {
      const ChallansRepo = require('../database/repositories/challans');
      const SettingsRepo = require('../database/repositories/settings');
      const basePrefix = await SettingsRepo.get('challan_prefix') || 'KA';
      const isSub = Boolean(data.isSubcontract || data.is_subcontract);
      const prefix = isSub ? `SC-${basePrefix}` : basePrefix;
      const challanNumber = (await ChallansRepo.getNextNumber(prefix)) + '-REJ';
      try {
        const challanId = await ChallansRepo.create({
          challanNumber,
          receiverName: data.receiverName,
          receiverContact: data.receiverContact,
          receiverAddress: data.receiverAddress,
          truckNumber: data.truckNumber || data.truck_number || data.trackNumber || data.track_number || null,
          notes: `[REJECTED] ${notes || 'No reason provided'}`,
          challanDate: new Date().toISOString(),
          isSubcontract: isSub,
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
        const isSub = Boolean(data.isSubcontract || data.is_subcontract);
        const gpNumber = (await GatePassRepo.getNextNumber(isSub ? 'SC-GP' : 'GP')) + '-REJ';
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

    const approvedBy = user?.id || null;
    const approvedByName = user?.fullName || user?.full_name || user?.username || null;
    const approvedByRole = user?.roleName || user?.role_name || null;
    const decidedAt = new Date().toISOString();

    await ApprovalsRepo.updateStatus(id, 'REJECTED', notes, null, null, {
      approvedBy,
      approvedByName,
      approvedByRole,
      decidedAt,
      currentData: data,
    });

    await AuditLogsRepo.create({
      userId: approvedBy,
      action: 'REJECT_REQUEST',
      entityType: 'approval',
      entityId: id,
      newValue: {
        requestId: id,
        type: request.type,
        status: 'REJECTED',
        requestedBy: request.requested_by,
        requesterName: request.requester_name || data?._approvalMeta?.requestedByName || null,
        rejectedBy: approvedBy,
        rejectedByName: approvedByName,
        rejectedByRole: approvedByRole,
        notes: notes || null,
        decidedAt,
      },
    });

    return { success: true };
  }
};

module.exports = ApprovalService;
