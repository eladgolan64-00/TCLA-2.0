import { useEffect, useState, useCallback } from 'react';
import { RefreshCw } from 'lucide-react';
import { dashboard } from '../lib/api';
import type { OverviewMetrics, FunnelStage, ReviewQueue } from '../lib/types';
import StatCard from '../components/StatCard';
import { LoadingState, ErrorState } from '../components/States';
import { TempBadge } from '../components/Badge';

function pct(n: number) {
  return `${(n * 100).toFixed(1)}%`;
}

const FUNNEL_STATUS_COLORS: Record<string, string> = {
  New: 'bg-gray-600',
  'In Sequence': 'bg-indigo-600',
  Replied: 'bg-blue-500',
  Interested: 'bg-emerald-500',
  Clarifying: 'bg-cyan-500',
  'Soft Opportunity': 'bg-amber-500',
  'Meeting Scheduling': 'bg-orange-500',
  'Meeting Scheduled': 'bg-emerald-600',
  'RFP Requested': 'bg-purple-500',
  'Not Interested': 'bg-red-500',
  Bounce: 'bg-red-700',
  'Do Not Contact': 'bg-gray-500',
};

export default function Dashboard() {
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [funnel, setFunnel] = useState<FunnelStage[]>([]);
  const [queue, setQueue] = useState<ReviewQueue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, f, q] = await Promise.all([
        dashboard.overview(),
        dashboard.funnel(),
        dashboard.review(),
      ]);
      setMetrics(m);
      setFunnel(f);
      setQueue(q);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (loading) return <LoadingState label="Loading dashboard…" />;
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!metrics) return null;

  const maxFunnelCount = Math.max(...funnel.map(f => f.count), 1);

  return (
    <div className="space-y-6">
      {/* Header row */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-white">Overview</h2>
          <p className="text-sm text-gray-500 mt-0.5">All-time metrics across all campaigns</p>
        </div>
        <button
          onClick={load}
          className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {/* Primary stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-4">
        <StatCard label="Total Leads" value={metrics.total_leads} />
        <StatCard label="Active Leads" value={metrics.active_leads} accent="indigo" />
        <StatCard label="Emails Sent" value={metrics.emails_sent} />
        <StatCard label="Replies" value={metrics.replies} accent="blue" />
        <StatCard
          label="Reply Rate"
          value={pct(metrics.reply_rate)}
          sub={`${metrics.unique_repliers} unique repliers`}
          accent="blue"
        />
      </div>

      {/* Pipeline stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
        <StatCard label="Interested" value={metrics.interested} accent="green" />
        <StatCard label="Clarifying" value={metrics.clarifying} accent="blue" />
        <StatCard label="Soft Opportunities" value={metrics.soft_opportunities} accent="amber" />
        <StatCard label="Meeting Scheduling" value={metrics.meetings_scheduling} accent="amber" />
        <StatCard label="Meetings Scheduled" value={metrics.meetings_scheduled} accent="green" />
        <StatCard label="RFP Requested" value={metrics.rfp_requested} accent="indigo" />
      </div>

      {/* Temperature + Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Temperature distribution */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-gray-300 mb-4">Lead Temperature</h3>
          <div className="space-y-3">
            {[
              { label: 'Hot', value: metrics.hot_leads, temp: 'hot', color: 'bg-red-500' },
              { label: 'Warm', value: metrics.warm_leads, temp: 'warm', color: 'bg-amber-500' },
              { label: 'Cold', value: metrics.cold_leads, temp: 'cold', color: 'bg-blue-500' },
            ].map(({ value, temp, color }) => (
              <div key={temp} className="flex items-center gap-3">
                <TempBadge temp={temp} />
                <div className="flex-1 bg-gray-800 rounded-full h-2">
                  <div
                    className={`h-2 rounded-full ${color}`}
                    style={{
                      width: `${metrics.total_leads > 0 ? (value / metrics.total_leads) * 100 : 0}%`,
                    }}
                  />
                </div>
                <span className="text-sm text-gray-300 w-8 text-right">{value}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Queue status */}
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-gray-300 mb-4">Queue Status</h3>
          <div className="space-y-2">
            {[
              {
                label: 'Pending Classification Review',
                value: queue?.pending_classification_review ?? metrics.pending_review,
                accent: 'text-amber-400',
              },
              {
                label: 'Pending Reply Drafts',
                value: queue?.pending_reply_drafts ?? 0,
                accent: 'text-amber-400',
              },
              {
                label: 'Pending Campaign Drafts',
                value: metrics.pending_drafts,
                accent: 'text-indigo-400',
              },
              {
                label: 'Approved Drafts',
                value: metrics.approved_drafts,
                accent: 'text-emerald-400',
              },
              {
                label: 'Failed Drafts',
                value: metrics.failed_drafts,
                accent: 'text-red-400',
              },
              {
                label: 'Failed Classifications',
                value: queue?.failed_classifications ?? 0,
                accent: 'text-red-400',
              },
              {
                label: 'Unmatched Inbox Events',
                value: queue?.unmatched_inbox_events ?? 0,
                accent: 'text-gray-400',
              },
            ].map(({ label, value, accent }) => (
              <div key={label} className="flex items-center justify-between py-1.5 border-b border-gray-800 last:border-0">
                <span className="text-sm text-gray-400">{label}</span>
                <span className={`text-sm font-semibold ${value > 0 ? accent : 'text-gray-600'}`}>
                  {value}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Funnel */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-gray-300 mb-4">Lead Funnel</h3>
        <div className="space-y-2">
          {funnel.filter(s => s.count > 0).map((stage) => (
            <div key={stage.status} className="flex items-center gap-3">
              <span className="text-xs text-gray-400 w-36 shrink-0">{stage.status}</span>
              <div className="flex-1 bg-gray-800 rounded-full h-2">
                <div
                  className={`h-2 rounded-full transition-all ${FUNNEL_STATUS_COLORS[stage.status] ?? 'bg-indigo-500'}`}
                  style={{ width: `${(stage.count / maxFunnelCount) * 100}%` }}
                />
              </div>
              <span className="text-xs text-gray-400 w-8 text-right">{stage.count}</span>
              <span className="text-xs text-gray-600 w-10 text-right">{stage.percentage_of_total}%</span>
            </div>
          ))}
          {funnel.every(s => s.count === 0) && (
            <p className="text-sm text-gray-600 text-center py-4">No leads in funnel yet</p>
          )}
        </div>
      </div>

      {/* Negative signals */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Not Interested" value={metrics.not_interested} accent="red" />
        <StatCard label="Bounced" value={metrics.bounce_count} accent="red" />
        <StatCard label="Suppressed" value={metrics.suppressed_count} accent="red" />
      </div>
    </div>
  );
}
