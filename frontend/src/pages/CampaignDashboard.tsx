import { useEffect, useState, useCallback } from 'react';
import { ArrowLeft, RefreshCw, TrendingUp, Users, Send, Target, Calendar, AlertCircle } from 'lucide-react';
import { dashboard } from '../lib/api';
import type { CampaignMetric, FunnelStage, OverviewMetrics } from '../lib/types';
import { CampaignStatusBadge } from '../components/Badge';
import { LoadingState, ErrorState } from '../components/States';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend,
} from 'recharts';

function pct(n: number) { return `${(n * 100).toFixed(1)}%`; }

// ─── Colours ──────────────────────────────────────────────────────────────────

const FUNNEL_COLORS: Record<string, string> = {
  'New': '#6366f1',
  'In Sequence': '#8b5cf6',
  'Replied': '#06b6d4',
  'Interested': '#10b981',
  'Clarifying': '#34d399',
  'Soft Opportunity': '#a3e635',
  'Meeting Scheduling': '#fbbf24',
  'Meeting Scheduled': '#f59e0b',
  'RFP Requested': '#fb923c',
  'Not Interested': '#6b7280',
  'Bounce': '#ef4444',
  'Do Not Contact': '#dc2626',
};

const PIE_COLORS = ['#10b981', '#06b6d4', '#a3e635', '#fbbf24', '#6366f1', '#6b7280', '#ef4444'];

// ─── Stat card ────────────────────────────────────────────────────────────────

function StatCard({ label, value, sub, icon: Icon, color = 'text-gray-200' }: {
  label: string;
  value: string | number;
  sub?: string;
  icon: React.ElementType;
  color?: string;
}) {
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs text-gray-500">{label}</p>
        <Icon size={14} className="text-gray-600" />
      </div>
      <p className={`text-2xl font-bold ${color}`}>{value}</p>
      {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
    </div>
  );
}

// ─── Campaign Detail view ─────────────────────────────────────────────────────

function CampaignDetail({ campaign, onBack }: { campaign: CampaignMetric; onBack: () => void }) {
  const [funnel, setFunnel] = useState<FunnelStage[]>([]);
  const [overview, setOverview] = useState<OverviewMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [f, o] = await Promise.all([
        dashboard.funnel({ campaign_id: campaign.campaign_id }),
        dashboard.overview({ campaign_id: campaign.campaign_id }),
      ]);
      setFunnel(f.filter((s) => s.count > 0));
      setOverview(o);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load campaign stats');
    } finally {
      setLoading(false);
    }
  }, [campaign.campaign_id]);

  useEffect(() => { load(); }, [load]);

  const pieData = overview ? [
    { name: 'Interested', value: overview.interested },
    { name: 'Clarifying', value: overview.clarifying },
    { name: 'Soft Opp.', value: overview.soft_opportunities },
    { name: 'Meeting Sched.', value: overview.meetings_scheduled },
    { name: 'RFP', value: overview.rfp_requested },
    { name: 'Not Interested', value: overview.not_interested },
    { name: 'Bounce', value: overview.bounce_count },
  ].filter((d) => d.value > 0) : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-gray-400 hover:text-gray-200 hover:bg-gray-800 transition-colors"
        >
          <ArrowLeft size={14} />
          All Campaigns
        </button>
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-white">{campaign.campaign_name}</h2>
          <CampaignStatusBadge status={campaign.campaign_status} />
        </div>
        <button onClick={load} className="ml-auto p-1.5 text-gray-500 hover:text-gray-300 hover:bg-gray-800 rounded-lg transition-colors">
          <RefreshCw size={13} />
        </button>
      </div>

      {loading ? (
        <LoadingState label="Loading campaign stats…" />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : (
        <>
          {/* Key metrics */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <StatCard label="Leads" value={campaign.leads_total} icon={Users} />
            <StatCard label="Emails Sent" value={campaign.emails_sent} icon={Send} />
            <StatCard
              label="Reply Rate"
              value={pct(campaign.reply_rate)}
              icon={TrendingUp}
              color={campaign.reply_rate > 0.1 ? 'text-emerald-400' : 'text-gray-200'}
            />
            <StatCard
              label="Interested"
              value={campaign.interested}
              icon={Target}
              color={campaign.interested > 0 ? 'text-emerald-400' : 'text-gray-400'}
            />
            <StatCard
              label="Meetings"
              value={campaign.meetings_scheduled}
              icon={Calendar}
              color={campaign.meetings_scheduled > 0 ? 'text-emerald-400' : 'text-gray-400'}
            />
            <StatCard
              label="Failed Drafts"
              value={campaign.failed_drafts}
              icon={AlertCircle}
              color={campaign.failed_drafts > 0 ? 'text-red-400' : 'text-gray-400'}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Funnel bar chart */}
            {funnel.length > 0 && (
              <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
                <h3 className="text-sm font-semibold text-gray-300 mb-4">Lead Funnel</h3>
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={funnel} layout="vertical" margin={{ left: 10, right: 20 }}>
                    <XAxis type="number" tick={{ fill: '#6b7280', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis
                      type="category"
                      dataKey="status"
                      tick={{ fill: '#9ca3af', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      width={110}
                    />
                    <Tooltip
                      contentStyle={{ background: '#111827', border: '1px solid #374151', borderRadius: 8, fontSize: 12 }}
                      labelStyle={{ color: '#e5e7eb' }}
                      itemStyle={{ color: '#a5b4fc' }}
                    />
                    <Bar dataKey="count" radius={[0, 4, 4, 0]}>
                      {funnel.map((entry) => (
                        <Cell key={entry.status} fill={FUNNEL_COLORS[entry.status] ?? '#6366f1'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}

            {/* Outcome pie chart */}
            {pieData.length > 0 && (
              <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
                <h3 className="text-sm font-semibold text-gray-300 mb-4">Lead Outcomes</h3>
                <ResponsiveContainer width="100%" height={260}>
                  <PieChart>
                    <Pie
                      data={pieData}
                      cx="50%"
                      cy="45%"
                      innerRadius={60}
                      outerRadius={95}
                      paddingAngle={2}
                      dataKey="value"
                    >
                      {pieData.map((_, index) => (
                        <Cell key={index} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{ background: '#111827', border: '1px solid #374151', borderRadius: 8, fontSize: 12 }}
                      labelStyle={{ color: '#e5e7eb' }}
                    />
                    <Legend
                      iconType="circle"
                      iconSize={8}
                      formatter={(value) => <span style={{ color: '#9ca3af', fontSize: 11 }}>{value}</span>}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Additional stats row */}
          {overview && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <p className="text-xs text-gray-500 mb-1">Unique Repliers</p>
                <p className="text-xl font-bold text-cyan-400">{overview.unique_repliers}</p>
              </div>
              <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <p className="text-xs text-gray-500 mb-1">Soft Opportunities</p>
                <p className="text-xl font-bold text-lime-400">{overview.soft_opportunities}</p>
              </div>
              <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <p className="text-xs text-gray-500 mb-1">Pending Drafts</p>
                <p className="text-xl font-bold text-indigo-400">{overview.pending_drafts}</p>
              </div>
              <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
                <p className="text-xs text-gray-500 mb-1">Bounces</p>
                <p className={`text-xl font-bold ${overview.bounce_count > 0 ? 'text-red-400' : 'text-gray-600'}`}>{overview.bounce_count}</p>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Campaign list ────────────────────────────────────────────────────────────

function CampaignListCard({ c, onClick }: { c: CampaignMetric; onClick: () => void }) {
  const replyPct = c.reply_rate * 100;
  const convPct = c.emails_sent > 0 ? (c.interested / c.emails_sent) * 100 : 0;

  return (
    <div
      onClick={onClick}
      className="bg-gray-900 border border-gray-800 rounded-xl p-5 cursor-pointer hover:border-indigo-500/40 hover:bg-gray-850 transition-all group"
    >
      <div className="flex items-start justify-between mb-4">
        <div>
          <p className="font-semibold text-gray-100 group-hover:text-white transition-colors">{c.campaign_name}</p>
        </div>
        <CampaignStatusBadge status={c.campaign_status} />
      </div>

      {/* Metrics grid */}
      <div className="grid grid-cols-3 gap-3 mb-4">
        <div className="text-center">
          <p className="text-lg font-bold text-gray-200">{c.leads_total}</p>
          <p className="text-xs text-gray-500">Leads</p>
        </div>
        <div className="text-center">
          <p className="text-lg font-bold text-gray-200">{c.emails_sent}</p>
          <p className="text-xs text-gray-500">Sent</p>
        </div>
        <div className="text-center">
          <p className={`text-lg font-bold ${c.interested > 0 ? 'text-emerald-400' : 'text-gray-400'}`}>{c.interested}</p>
          <p className="text-xs text-gray-500">Interested</p>
        </div>
      </div>

      {/* Progress bars */}
      <div className="space-y-2">
        <div>
          <div className="flex justify-between text-xs text-gray-500 mb-1">
            <span>Reply Rate</span>
            <span className={replyPct > 10 ? 'text-emerald-400' : 'text-gray-400'}>{pct(c.reply_rate)}</span>
          </div>
          <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${Math.min(100, replyPct * 3)}%` }}
            />
          </div>
        </div>
        <div>
          <div className="flex justify-between text-xs text-gray-500 mb-1">
            <span>Conversion</span>
            <span className={convPct > 5 ? 'text-indigo-400' : 'text-gray-400'}>{convPct.toFixed(1)}%</span>
          </div>
          <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-indigo-500 transition-all"
              style={{ width: `${Math.min(100, convPct * 5)}%` }}
            />
          </div>
        </div>
      </div>

      {c.meetings_scheduled > 0 && (
        <div className="mt-3 pt-3 border-t border-gray-800 flex items-center gap-1.5">
          <Calendar size={12} className="text-emerald-400" />
          <span className="text-xs text-emerald-400 font-medium">{c.meetings_scheduled} meeting{c.meetings_scheduled !== 1 ? 's' : ''} scheduled</span>
        </div>
      )}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function CampaignDashboard() {
  const [campaigns, setCampaigns] = useState<CampaignMetric[]>([]);
  const [selected, setSelected] = useState<CampaignMetric | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setCampaigns(await dashboard.campaigns());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load campaigns');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (selected) {
    return <CampaignDetail campaign={selected} onBack={() => setSelected(null)} />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-gray-500">{campaigns.length} campaign{campaigns.length !== 1 ? 's' : ''} — לחץ על קמפיין לצפייה בסטטיסטיקות</p>
        </div>
        <button onClick={load} className="p-2 text-gray-400 hover:text-gray-200 hover:bg-gray-800 rounded-lg transition-colors">
          <RefreshCw size={14} />
        </button>
      </div>

      {/* Summary bar */}
      {campaigns.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: 'Total Leads', value: campaigns.reduce((s, c) => s + c.leads_total, 0), color: 'text-gray-200' },
            { label: 'Total Sent', value: campaigns.reduce((s, c) => s + c.emails_sent, 0), color: 'text-gray-200' },
            { label: 'Total Interested', value: campaigns.reduce((s, c) => s + c.interested, 0), color: 'text-emerald-400' },
            { label: 'Total Meetings', value: campaigns.reduce((s, c) => s + c.meetings_scheduled, 0), color: 'text-emerald-400' },
          ].map(({ label, value, color }) => (
            <div key={label} className="bg-gray-900 border border-gray-800 rounded-xl p-4">
              <p className="text-xs text-gray-500">{label}</p>
              <p className={`text-2xl font-bold mt-1 ${color}`}>{value}</p>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <LoadingState label="Loading campaigns…" />
      ) : error ? (
        <ErrorState message={error} onRetry={load} />
      ) : campaigns.length === 0 ? (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-10 text-center">
          <p className="text-gray-500">No campaigns yet</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {campaigns.map((c) => (
            <CampaignListCard key={c.campaign_id} c={c} onClick={() => setSelected(c)} />
          ))}
        </div>
      )}
    </div>
  );
}
