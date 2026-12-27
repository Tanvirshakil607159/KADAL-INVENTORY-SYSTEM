import React, { useEffect, useState } from 'react';
import useStore from '../../store/useStore';
import { AlertTriangle } from 'lucide-react';

export default function ConfirmDialog() {
  const { confirmDialog, closeConfirm } = useStore();
  const [text, setText] = useState('');
  useEffect(() => { setText(''); }, [confirmDialog]);
  if (!confirmDialog) return null;

  const asksText = Boolean(confirmDialog.inputLabel);
  const confirm = () => {
    if (asksText && !text.trim()) return;
    closeConfirm(asksText ? text.trim() : true);
  };

  return (
    <div className="modal-overlay confirm-overlay" onClick={() => closeConfirm(false)}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
        <div className="modal-body">
          <div className={`confirm-icon ${confirmDialog.type || 'danger'}`}>
            <AlertTriangle size={24} />
          </div>
          <h3 className="confirm-title">{confirmDialog.title || 'Are you sure?'}</h3>
          <p className="confirm-message" style={{ whiteSpace: 'pre-line', textAlign: confirmDialog.hideCancel ? 'left' : undefined }}>{confirmDialog.message}</p>
          {asksText && (
            <div className="form-group">
              <label className="form-label" htmlFor="confirm-text">{confirmDialog.inputLabel}</label>
              <input
                id="confirm-text"
                className="form-input"
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') confirm(); }}
              />
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
            {!confirmDialog.hideCancel && (
              <button className="btn btn-outline" onClick={() => closeConfirm(false)}>
                {confirmDialog.cancelText || 'Cancel'}
              </button>
            )}
            <button className={`btn btn-${confirmDialog.type || 'danger'}`} onClick={confirm} disabled={asksText && !text.trim()}>
              {confirmDialog.confirmText || 'Confirm'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
