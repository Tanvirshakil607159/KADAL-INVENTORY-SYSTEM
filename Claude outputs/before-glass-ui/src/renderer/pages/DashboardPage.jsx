import React, { useEffect, useMemo, useState } from 'react';
import { Package, Boxes, AlertTriangle, FileText, TrendingDown, CircleDollarSign, RotateCcw, Clock, ShieldAlert, Activity, CalendarDays, RefreshCw, Truck } from 'lucide-react';
import useStore from '../store/useStore';
import { getVisibleNavItems } from '../utils/moduleNavigation';

const number = (value) => Number(value || 0).toLocaleString();
const money = (value) => Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const QUICK_ACTIONS = ['challan', 'stock-in-out', 'inventory', 'requisition', 'gate-pass'];

function greeting(date) {
  const h = date.getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

function MetricCard({ icon: Icon, label, value, tone, index }) {
  return (
    <div className="overview-metric" data-tone={tone} style={{ '--icon-delay': `${index * -1.3}s` }}>
      <div className="metric-top"><span className="metric-icon"><Icon size={22} /></span><span className="metric-label">{label}</span></div>
      <div className="metric-value">{value}</div>
    </div>
  );
}

export default function DashboardPage() {
  const user = useStore(state => state.user);
  const setPage = useStore(state => state.setPage);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const now = new Date();

  useEffect(() => { loadStats(); }, []);

  const quickActions = useMemo(() => {
    const visible = getVisibleNavItems(user, {});
    return QUICK_ACTIONS
      .map((id) => visible.find((item) => item.id === id))
      .filter(Boolean)
      .slice(0, 3);
  }, [user]);

  const loadStats = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await window.kadal.dashboard.getStats();
      if (!res.success || !res.data) throw new Error('Unable to load overview');
      setStats(res.data);
      setUpdatedAt(new Date());
    } catch {
      setError('The overview didn’t refresh. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  const activity = [
    { label: 'Low stock alerts', value: stats?.lowStockCount, icon: AlertTriangle, tone: 'peach' },
    { label: 'Today’s challans', value: stats?.todayChallans, icon: FileText, tone: 'cobalt' },
    { label: 'Waiting for gate pass', value: stats?.waitingForGatePass, icon: Truck, tone: 'tangerine' },
    { label: 'Pending returns', value: stats?.pendingReturns, icon: RotateCcw, tone: 'violet' },
    { label: 'Overdue returns', value: stats?.overdueReturns, icon: Clock, tone: 'rose' },
    { label: 'Damaged / rejected', value: stats?.totalDamaged, icon: ShieldAlert, tone: 'mint' },
  ];

  const firstName = user?.fullName ? user.fullName.trim().split(/\s+/)[0] : '';

  return (
    <div className="dashboard-page" aria-busy={loading}>
      <section className="welcome-card">
        <div className="welcome-copy">
          <span className="welcome-kicker"><CalendarDays size={14} />{now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
          <h1>{greeting(now)}{firstName ? `, ${firstName}` : ''}<span className="welcome-period">.</span></h1>
          <p>Here’s what’s moving through the store today: stock, deliveries and anything that needs a decision.</p>
        </div>
        {quickActions.length > 0 && (
          <div className="welcome-actions" role="group" aria-label="Quick actions">
            {quickActions.map((item) => {
              const Icon = item.icon;
              return (
                <button key={item.id} type="button" className="quick-action" data-module={item.id} onClick={() => setPage(item.id)}>
                  <span className="quick-action-icon"><Icon size={17} /></span>
                  {item.label}
                </button>
              );
            })}
          </div>
        )}
      </section>

      <div className="dashboard-section-heading">
        <div><h2>Inventory overview</h2><p>A snapshot of your current stock.</p></div>
        <button className="btn btn-secondary overview-refresh" onClick={loadStats} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'is-refreshing' : ''} /> {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {error && <div className="overview-error" role="alert"><AlertTriangle size={18} /><span>{error}{stats && ' Showing the last loaded figures.'}</span></div>}
      {loading && !stats && <div className="overview-loading" role="status"><Package size={26} /><span>Loading your inventory overview…</span></div>}
      {stats && <>
        <div className="overview-grid">
          <MetricCard icon={Package} label="Total items" value={number(stats.totalItems)} tone="cobalt" index={0} />
          <MetricCard icon={Boxes} label="Current stock" value={number(Math.round(stats.totalStock || 0))} tone="violet" index={1} />
          <MetricCard icon={CircleDollarSign} label="Stock value (BDT)" value={`৳ ${money(stats.totalValue?.BDT)}`} tone="mint" index={2} />
          <MetricCard icon={CircleDollarSign} label="Stock value (USD)" value={`$ ${money(stats.totalValue?.USD)}`} tone="peach" index={3} />
        </div>
        <section className="activity-panel">
          <div className="activity-heading"><span className="section-icon" data-tone="rose"><Activity size={18} /></span><div><h2>Today’s activity</h2><p>Deliveries, returns, and items that need attention.</p></div></div>
          <div className="activity-grid">
            {activity.map(({ label, value, icon: Icon, tone }, index) => <div className="activity-item" key={label} data-tone={tone} style={{ '--icon-delay': `${index * -0.8}s` }}>
              <span className="activity-icon"><Icon size={18} /></span><div><strong>{number(value)}</strong><span>{label}</span></div>
            </div>)}
          </div>
        </section>
        <div className="dashboard-tables">
          <section className="card dashboard-table-card">
            <div className="card-header"><div className="table-heading"><span className="section-icon" data-tone="cobalt"><FileText size={19} /></span><div><h3 className="card-title">Recent challans</h3><p>Your latest delivery documents</p></div></div></div>
            {stats.recentChallans?.length > 0 ? (
              <div className="table-wrapper"><table className="data-table">
                <thead><tr><th>Challan No</th><th>Receiver</th><th>Items</th><th>Status</th></tr></thead>
                <tbody>{stats.recentChallans.map(c => <tr key={c.id}>
                  <td className="text-mono fw-bold">{c.challan_number}</td><td>{c.receiver_name}</td><td className="text-center">{c.item_count}</td>
                  <td><span className={`badge badge-${c.status === 'ACTIVE' ? 'success' : 'danger'}`}>{c.status}</span></td>
                </tr>)}</tbody>
              </table></div>
            ) : <div className="dashboard-empty" data-tone="cobalt"><FileText size={28} /><strong>No challans yet</strong><p>Challans you create will show up here.</p></div>}
          </section>
          <section className="card dashboard-table-card">
            <div className="card-header"><div className="table-heading"><span className="section-icon" data-tone="peach"><TrendingDown size={19} /></span><div><h3 className="card-title">Low stock alerts</h3><p>Items below their minimum level</p></div></div></div>
            {stats.lowStockItems?.length > 0 ? (
              <div className="table-wrapper"><table className="data-table">
                <thead><tr><th>Item</th><th>Current</th><th>Min Level</th></tr></thead>
                <tbody>{stats.lowStockItems.slice(0, 8).map(item => <tr key={item.id}>
                  <td><div className="fw-bold">{item.name}</div><div className="text-muted">{item.item_code}</div></td>
                  <td className="text-mono text-danger fw-bold">{item.current_stock} {item.unit}</td><td className="text-mono">{item.min_stock_level} {item.unit}</td>
                </tr>)}</tbody>
              </table></div>
            ) : <div className="dashboard-empty" data-tone="mint"><Package size={28} /><strong>Everything is well stocked</strong><p>No items are below their minimum level.</p></div>}
          </section>
        </div>
        <p className="overview-updated" role="status">Last refreshed {updatedAt?.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</p>
      </>}
    </div>
  );
}
