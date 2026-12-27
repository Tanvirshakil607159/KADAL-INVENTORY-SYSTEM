import React, { useRef, useState } from 'react';
import useStore from '../../store/useStore';
import { Clock, CheckCircle, XCircle, Edit2, Download, FileText, Printer, Eye, List, UserCheck } from 'lucide-react';
import ProformaInvoicePrintView from '../finance/ProformaInvoicePrintView';
import PiApprovalEditor from '../finance/PiApprovalEditor';
import { parseApprovalData, buildPrintPi, toEditForm, buildApprovalPayload } from '../finance/piApprovalUtils';

export default function ApprovalReviewModal({ data, onSaved }) {
  const { addToast, closeModal, openModal, setModalMinimized, modal, user, showConfirm } = useStore();
  const { selectedRequest, renderDataDetail } = data;
  const isMinimized = modal?.isMinimized;
  const isAdmin = user?.roleName === 'Super Admin' || user?.roleName === 'Admin';
  const isPi = selectedRequest.type === 'CREATE_PI' || selectedRequest.type === 'UPDATE_PI';
  
  const [notes, setNotes] = useState('');
  // PI approval: local copy of request data so admin edits show immediately
  const [piData, setPiData] = useState(() => (isPi ? parseApprovalData(selectedRequest.data) : null));
  const [piTab, setPiTab] = useState('preview');
  const [editingPi, setEditingPi] = useState(false);
  const [savingPi, setSavingPi] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const decidingRef = useRef(false); // stops a double click before the buttons are redrawn

  const decideOnce = async (action) => {
    if (decidingRef.current) return;
    decidingRef.current = true;
    setDeciding(true);
    try { await action(); } finally {
      decidingRef.current = false;
      setDeciding(false);
    }
  };
  const canEditPi = isPi && isAdmin && selectedRequest.status === 'PENDING' && !piData?.isBilled;

  const handleSavePi = async (form) => {
    setSavingPi(true);
    try {
      const payload = buildApprovalPayload(form, piData);
      const res = await window.kadal.approvals.updateData(selectedRequest.id, payload);
      if (res && res.success) {
        setPiData(payload);
        setEditingPi(false);
        setPiTab('preview');
        addToast('success', 'Proforma Invoice updated');
        if (onSaved) onSaved();
      } else {
        addToast('error', (res && res.error) || 'Failed to update Proforma Invoice');
      }
    } catch (err) { addToast('error', err.message); }
    finally { setSavingPi(false); }
  };

  const handleExportPiPdf = async () => {
    try {
      await window.kadal.finance.exportPdf(buildPrintPi(piData));
      addToast('success', 'Report exported successfully');
    } catch (err) { addToast('error', err.message || 'PDF export is not available'); }
  };

  const handleApprove = async () => {
    // Duplicate check for Challan requests
    if (selectedRequest.type === 'CREATE_CHALLAN') {
      const items = selectedRequest.data?.items || [];
      const seenItems = new Set();
      let hasDuplicate = false;
      for (const it of items) {
        const namePart = String(it.name || '').trim().toLowerCase();
        const sizePart = String(it.size || '').trim().toLowerCase();
        const key = `${namePart}|${sizePart}`;
        if (seenItems.has(key)) {
          hasDuplicate = true;
          break;
        }
        seenItems.add(key);
      }


      if (hasDuplicate) {
        const confirmed = await showConfirm({
          title: 'Duplicate Items Detected',
          message: 'It seems items are duplicate please check before submit/approved. Do you want to proceed?',
          confirmText: 'Checked',
          cancelText: 'Cancel',
          type: 'warning'
        });
        if (!confirmed) return;
      }
    }

    try {
      const res = await window.kadal.approvals.approve(selectedRequest.id, notes);
      if (res.success) {
        addToast('success', 'Request approved');
        if (selectedRequest?.type === 'UPDATE_ITEM' || selectedRequest?.type === 'CREATE_PI' || selectedRequest?.type === 'UPDATE_PI') {
          window.dispatchEvent(new CustomEvent('kadal:item-updated', { detail: { id: selectedRequest.data?.id || selectedRequest.data?.piId } }));
        }
        if (onSaved) onSaved();
        closeModal();
      } else addToast('error', res.error);
    } catch (err) { addToast('error', err.message); }
  };

  const handleReject = async () => {
    try {
      const res = await window.kadal.approvals.reject(selectedRequest.id, notes);
      if (res.success) {
        addToast('success', 'Request rejected');
        if (onSaved) onSaved();
        closeModal();
      } else addToast('error', res.error);
    } catch (err) { addToast('error', err.message); }
  };

  const handleEditData = () => {
    if (selectedRequest.type === 'CREATE_ITEM' || selectedRequest.type === 'UPDATE_ITEM') {
      const itemData = selectedRequest.type === 'UPDATE_ITEM' ? selectedRequest.data.data : selectedRequest.data;
      openModal('ITEM_FORM', {
        item: selectedRequest.type === 'UPDATE_ITEM' 
          ? { ...selectedRequest.data.oldData, ...itemData } 
          : selectedRequest.data,
        buyers: data.buyers,
        distinctValues: data.distinctValues,
        isApprovalEdit: true,
        isNewItem: selectedRequest.type === 'CREATE_ITEM',
        // We pass a custom save handler
        overrideSave: async (updatedForm) => {
          let newData;
          if (selectedRequest.type === 'UPDATE_ITEM') {
            newData = { ...selectedRequest.data, data: updatedForm };
          } else {
            newData = updatedForm;
          }
          const res = await window.kadal.approvals.updateData(selectedRequest.id, newData);
          if (res.success) {
            addToast('success', 'Request data updated');
            if (onSaved) onSaved();
            closeModal(); // Close both for safety, or we could refresh
          } else addToast('error', res.error);
        }
      });
    }
  };

  const handleDownload = async (type) => {
    try {
      if (selectedRequest.type === 'CREATE_CHALLAN') {
        if (type === 'pdf') await window.kadal.challans.exportPdf(selectedRequest.entityId);
        else await window.kadal.challans.exportExcel(selectedRequest.entityId);
      } else if (selectedRequest.type === 'CREATE_GATE_PASS') {
        await window.kadal.gatePass.exportPdf(selectedRequest.entityId);
      } else if (selectedRequest.type === 'CREATE_ISSUE' || selectedRequest.type === 'REISSUE_ITEM') {
        if (type === 'pdf') await window.kadal.issues.exportPdf(selectedRequest.entityId);
        else await window.kadal.issues.exportExcel(selectedRequest.entityId);
      } else if (selectedRequest.type === 'CREATE_PI' || selectedRequest.type === 'UPDATE_PI') {
        if (type === 'pdf') await window.kadal.finance.exportPdf(selectedRequest.entityId);
      }
      addToast('success', 'Report exported successfully');
    } catch (err) { addToast('error', err.message); }
  };

  return (
    <div className={`modal-overlay ${isMinimized ? 'minimized-mode' : ''}`}>
      <div className={`modal ${isMinimized ? 'minimized' : ''}`} style={{ maxWidth: isPi ? (editingPi ? 1120 : 960) : 650, width: isPi ? '96vw' : undefined }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title flex items-center gap-2">
            <Clock size={18} className="text-warning" />
            {selectedRequest.status === 'PENDING' ? 'Review Request' : 'Request Details'}: {selectedRequest.type === 'REISSUE_ITEM' ? 'Re-issue Items' : selectedRequest.type === 'CREATE_PI' ? 'Proforma Invoice' : selectedRequest.type === 'UPDATE_PI' ? 'Update Proforma Invoice' : selectedRequest.type.replace(/_/g, ' ')}
          </div>
          <div className="modal-controls">
            <button className="btn-control btn-minimize" onClick={() => setModalMinimized(!isMinimized)} title={isMinimized ? 'Restore' : 'Minimize'}>{isMinimized ? '+' : '-'}</button>
            <button className="btn-control btn-close" onClick={closeModal} title="Close">✕</button>
          </div>
        </div>
        <div className="modal-body">
          <div style={{ marginBottom: 24 }}>
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 12,
              marginBottom: 18,
              padding: '12px 14px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--bg-secondary, rgba(128,128,128,0.06))'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="topbar-user-avatar">{selectedRequest.requester_name?.charAt(0) || '?'}</div>
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                    Requested By
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{selectedRequest.requester_name || 'Unknown'}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {new Date(selectedRequest.created_at).toLocaleString()}
                  </div>
                  {selectedRequest.inventory_verified_by && (
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                      Inventory Verified By: <strong>{selectedRequest.inventory_verified_by}</strong>
                    </div>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderLeft: '1px solid var(--border)', paddingLeft: 12 }}>
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                    {selectedRequest.status === 'PENDING'
                      ? 'Decision Status'
                      : selectedRequest.status === 'APPROVED'
                        ? 'Approved By'
                        : 'Rejected By'}
                  </div>
                  {selectedRequest.status === 'PENDING' ? (
                    <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 2 }}>
                      Awaiting approval
                    </div>
                  ) : (
                    <>
                      <div style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <UserCheck size={14} color={selectedRequest.status === 'APPROVED' ? 'var(--success)' : 'var(--danger)'} />
                        <span>{selectedRequest.approver_name || 'Not recorded'}</span>
                        {selectedRequest.approver_role && (
                          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-muted)' }}>
                            ({selectedRequest.approver_role})
                          </span>
                        )}
                      </div>
                      {selectedRequest.decided_at && (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {new Date(selectedRequest.decided_at).toLocaleString()}
                        </div>
                      )}
                    </>
                  )}
                </div>
                <span
                  className={`badge badge-${selectedRequest.status === 'PENDING' ? 'warning' : selectedRequest.status === 'APPROVED' ? 'success' : 'danger'}`}
                  style={{ fontSize: 12, padding: '5px 12px' }}
                >
                  {selectedRequest.status}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-secondary)' }}>{isPi && editingPi ? 'Edit Proforma Invoice' : 'Request Data'}</div>
              {selectedRequest.status === 'PENDING' && isAdmin && (selectedRequest.type === 'CREATE_ITEM' || selectedRequest.type === 'UPDATE_ITEM') && (
                <button className="btn btn-ghost btn-sm" onClick={handleEditData}>
                  <Edit2 size={14} /> Edit Data
                </button>
              )}
              {isPi && !editingPi && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button id="pi-tab-preview" className={`btn btn-sm ${piTab === 'preview' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setPiTab('preview')}>
                    <Eye size={14} /> PDF Preview
                  </button>
                  <button id="pi-tab-details" className={`btn btn-sm ${piTab === 'details' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setPiTab('details')}>
                    <List size={14} /> Details
                  </button>
                  {piTab === 'preview' && (
                    <>
                      <button id="pi-preview-print" className="btn btn-ghost btn-sm" onClick={() => window.print()}>
                        <Printer size={14} /> Print
                      </button>
                      <button id="pi-preview-export" className="btn btn-ghost btn-sm" onClick={handleExportPiPdf}>
                        <FileText size={14} /> Export PDF
                      </button>
                    </>
                  )}
                  {canEditPi && (
                    <button id="pi-edit-btn" className="btn btn-outline btn-sm" onClick={() => setEditingPi(true)}>
                      <Edit2 size={14} /> Edit PI
                    </button>
                  )}
                </div>
              )}
            </div>

            {isPi ? (
              editingPi ? (
                <PiApprovalEditor
                  initialForm={toEditForm(piData)}
                  saving={savingPi}
                  onSave={handleSavePi}
                  onCancel={() => setEditingPi(false)}
                />
              ) : piTab === 'preview' ? (
                <>
                  <style>{`@media print { .pi-approval-preview-scroll { overflow: visible !important; max-height: none !important; background: none !important; padding: 0 !important; } }`}</style>
                  <div
                    className="pi-approval-preview-scroll"
                    style={{ overflow: 'auto', maxHeight: '62vh', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-secondary, rgba(128,128,128,0.08))' }}
                  >
                    <div style={{ width: 'max-content', minWidth: '100%' }}>
                      <ProformaInvoicePrintView pi={buildPrintPi(piData)} mode="pi" isModal={false} />
                    </div>
                  </div>
                </>
              ) : renderDataDetail(piData, selectedRequest.type)
            ) : renderDataDetail(selectedRequest.data, selectedRequest.type)}

            {selectedRequest.status !== 'PENDING' && selectedRequest.notes && (
              <div className="approval-section" style={{ marginTop: 20, borderLeft: `4px solid var(--${selectedRequest.status === 'APPROVED' ? 'success' : 'danger'})` }}>
                <div className="approval-section-title">Admin Response Notes</div>
                <p style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{selectedRequest.notes}</p>
              </div>
            )}

            {selectedRequest.status === 'APPROVED' && selectedRequest.entityId && (
              <div className="approval-section" style={{ marginTop: 20, borderLeft: '4px solid var(--accent)', background: 'var(--accent-dim)' }}>
                <div className="approval-section-title" style={{ color: 'var(--accent)' }}>Generated Document</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
                  <div className="badge badge-outline" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
                    {selectedRequest.entityNumber || 'Document Created'}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-ghost btn-sm" onClick={() => handleDownload('pdf')}>
                      <FileText size={14} /> PDF
                    </button>
                    {(selectedRequest.type === 'CREATE_CHALLAN' || selectedRequest.type === 'CREATE_ISSUE' || selectedRequest.type === 'REISSUE_ITEM') && (
                      <button className="btn btn-ghost btn-sm" onClick={() => handleDownload('excel')}>
                        <Download size={14} /> Excel
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {selectedRequest.status === 'PENDING' && !editingPi && (
            <div className="approval-notes-box">
              <div className="form-group">
                <label className="form-label">Decision Notes</label>
                <textarea 
                  className="form-textarea" 
                  rows={3} 
                  placeholder="Enter reason for approval or rejection (optional)..." 
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                />
              </div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={closeModal}>{selectedRequest.status === 'PENDING' ? 'Later' : 'Close'}</button>
          {selectedRequest.status === 'PENDING' && isAdmin && !editingPi && (
            <>
              <button className="btn btn-danger" onClick={() => decideOnce(handleReject)} disabled={deciding}>
                <XCircle size={16} /> Reject Request
              </button>
              <button className="btn btn-primary" onClick={() => decideOnce(handleApprove)} disabled={deciding}>
                <CheckCircle size={16} /> {deciding ? 'Working...' : 'Approve & Execute'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
