import React, { useState, useEffect, useCallback } from 'react';
import {
  Repeat, Package, FileText, Send, Factory, ClipboardList,
  PackageCheck, Truck, Landmark, ChevronRight, BarChart3
} from 'lucide-react';
import SubcontractInventoryTab from '../components/subcontract/SubcontractInventoryTab';
import SubcontractPiTab from '../components/subcontract/SubcontractPiTab';
import SubcontractIssueProductionTab from '../components/subcontract/SubcontractIssueProductionTab';
import SubcontractChallanDeliveryTab from '../components/subcontract/SubcontractChallanDeliveryTab';
import SubcontractGatePassBillTab from '../components/subcontract/SubcontractGatePassBillTab';
import SubcontractReportView from '../components/subcontract/SubcontractReportView';
import IssuePage from './IssuePage';
import ChallanPage from './ChallanPage';
import ChallanHistoryPage from './ChallanHistoryPage';
import GatePassPage from './GatePassPage';

const STAGES = [
  { id: 'inventory', step: 1, label: 'Client Raw & Inventory', short: 'Inventory', icon: Package },
  { id: 'pi', step: 2, label: 'Proforma Invoice (PI)', short: 'Create PI', icon: FileText },
  { id: 'issue', step: 3, label: 'Issue for Production', short: 'Issue', icon: Send },
  { id: 'production', step: 4, label: 'Produced Product', short: 'Production', icon: Factory },
  { id: 'challan', step: 5, label: 'Challan', short: 'Challan', icon: ClipboardList },
  { id: 'delivery', step: 6, label: 'Delivery & Receipt', short: 'Delivery', icon: PackageCheck },
  { id: 'gate-pass', step: 7, label: 'Gate Pass', short: 'Gate Pass', icon: Truck },
  { id: 'bill', step: 8, label: 'Commercial Bill', short: 'Bill', icon: Landmark },
  { id: 'report', step: 9, label: 'Subcontract Report', short: 'Report', icon: BarChart3 },
];

export default function SubcontractPage() {
  const [activeStage, setActiveStage] = useState('inventory');
  const [challanSubTab, setChallanSubTab] = useState('create'); // 'create' | 'history'
  const [counts, setCounts] = useState({
    rawItems: 0,
    productItems: 0,
    pis: 0,
    issues: 0,
    productions: 0,
    challans: 0,
    pendingReceipts: 0,
    gatePasses: 0,
    bills: 0,
    readyToBill: 0,
  });

  const refreshCounts = useCallback(async () => {
    try {
      const [itRes, piRes, issRes, prodRes, chRes, gpRes] = await Promise.all([
        window.kadal.items.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.finance.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.issues.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.production.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.challans.getAll({ subcontract: true }).catch(() => ({ success: false })),
        window.kadal.gatePass.getAll({ subcontract: true }).catch(() => ({ success: false })),
      ]);
      const items = itRes?.success ? (itRes.data || []) : [];
      const pis = piRes?.success ? (piRes.data || []) : [];
      const issues = issRes?.success ? (issRes.data || []) : [];
      const prods = prodRes?.success ? (prodRes.data || []) : [];
      const challans = chRes?.success ? (chRes.data || []) : [];
      const gps = gpRes?.success ? (gpRes.data || []) : [];

      const activeChallans = challans.filter(c => c.status === 'ACTIVE');
      setCounts({
        rawItems: items.filter(i => i.subcontract_role === 'RAW').length,
        productItems: items.filter(i => i.subcontract_role === 'PRODUCT').length,
        pis: pis.length,
        issues: issues.length,
        productions: prods.length,
        challans: activeChallans.length,
        pendingReceipts: activeChallans.filter(c => (c.received_status || 'PENDING') !== 'RECEIVED').length,
        gatePasses: gps.length,
        bills: pis.filter(p => p.status === 'BILLED' || Boolean(p.bill_number)).length,
        readyToBill: pis.filter(p => p.is_100_percent_received && p.status !== 'BILLED').length,
      });
    } catch (e) {}
  }, []);

  useEffect(() => { refreshCounts(); }, [refreshCounts]);

  const getStageBadge = (id) => {
    switch (id) {
      case 'inventory': return counts.rawItems + counts.productItems;
      case 'pi': return counts.pis;
      case 'issue': return counts.issues;
      case 'production': return counts.productions;
      case 'challan': return counts.challans;
      case 'delivery': return counts.pendingReceipts > 0 ? `${counts.pendingReceipts} pending` : counts.challans;
      case 'gate-pass': return counts.gatePasses;
      case 'bill': return counts.readyToBill > 0 ? `${counts.readyToBill} ready` : counts.bills;
      case 'report': return counts.rawItems + counts.productItems;
      default: return 0;
    }
  };

  return (
    <div className="page-container">
      {/* Dedicated Subcontract Header */}
      <div className="card" style={{ marginBottom: 16, padding: '14px 18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: 38, height: 38, borderRadius: 10,
              background: 'rgba(99,102,241,0.14)', color: 'var(--accent)',
              display: 'flex', alignItems: 'center', justifyContent: 'center'
            }}>
              <Repeat size={20} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>Subcontract Module</h2>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Dedicated workspace exclusively for Client-provided raw materials → PI → Factory Issue → Production → Challan → Delivery → Gate Pass → Commercial Bill
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
            <span className="badge badge-warning">Client Raw Mat: {counts.rawItems}</span>
            <span className="badge badge-info">Target Products: {counts.productItems}</span>
            <span className="badge badge-success">Commercial Bills: {counts.bills}</span>
          </div>
        </div>

        {/* End-to-End 8-Stage Pipeline Navigation */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          {STAGES.map((stage, idx) => {
            const Icon = stage.icon;
            const active = activeStage === stage.id;
            return (
              <React.Fragment key={stage.id}>
                <button
                  type="button"
                  onClick={() => setActiveStage(stage.id)}
                  className={`btn btn-sm ${active ? 'btn-primary' : 'btn-outline'}`}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: active ? 700 : 500 }}
                >
                  <Icon size={14} />
                  <span>{stage.step}. {stage.short}</span>
                  <span style={{
                    padding: '1px 6px',
                    borderRadius: 999,
                    fontSize: 10,
                    background: active ? 'rgba(255,255,255,0.22)' : 'var(--bg-tertiary)',
                  }}>
                    {getStageBadge(stage.id)}
                  </span>
                </button>
                {idx < STAGES.length - 1 && (
                  <ChevronRight size={13} style={{ opacity: 0.4 }} />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* Active Stage Workspace */}
      {activeStage === 'inventory' && (
        <SubcontractInventoryTab onDataChanged={refreshCounts} />
      )}
      {activeStage === 'pi' && (
        <SubcontractPiTab onDataChanged={refreshCounts} onJumpToStage={setActiveStage} />
      )}
      {activeStage === 'issue' && (
        <IssuePage subcontract={true} />
      )}
      {activeStage === 'production' && (
        <SubcontractIssueProductionTab key="sc-production" mode="production" onDataChanged={refreshCounts} onJumpToStage={setActiveStage} />
      )}
      {activeStage === 'challan' && (
        <div>
          <div className="tabs" style={{ marginBottom: 14 }}>
            <button
              type="button"
              className={`tab ${challanSubTab === 'create' ? 'active' : ''}`}
              onClick={() => setChallanSubTab('create')}
            >
              Create Challan
            </button>
            <button
              type="button"
              className={`tab ${challanSubTab === 'history' ? 'active' : ''}`}
              onClick={() => setChallanSubTab('history')}
            >
              Challan History
            </button>
          </div>
          {challanSubTab === 'create' ? (
            <ChallanPage
              subcontract={true}
              onCreated={() => {
                refreshCounts();
                setChallanSubTab('history');
              }}
            />
          ) : (
            <ChallanHistoryPage subcontract={true} />
          )}
        </div>
      )}
      {activeStage === 'delivery' && (
        <SubcontractChallanDeliveryTab key="sc-delivery" mode="delivery" onDataChanged={refreshCounts} onJumpToStage={setActiveStage} />
      )}
      {activeStage === 'gate-pass' && (
        <GatePassPage subcontract={true} />
      )}
      {activeStage === 'bill' && (
        <SubcontractGatePassBillTab key="sc-bill" mode="bill" onDataChanged={refreshCounts} />
      )}
      {activeStage === 'report' && (
        <SubcontractReportView />
      )}
    </div>
  );
}
