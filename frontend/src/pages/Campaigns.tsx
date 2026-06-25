import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, Plus, ChevronRight, LayoutGrid, List } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { dashboard, campaigns as campaignsApi } from '../lib/api';
import type { CampaignMetric } from '../lib/types';
import { CampaignStatusBadge } from '../components/Badge';
import { LoadingState, ErrorState } from '../components/States';
import Modal, { Field, Input, Select, SubmitButton } from '../components/Modal';

function pct(n: number) {
  return `${(n * 100).toFixed(1)}%`;
}

// ─── Create Campaign Modal ────────────────────────────────────────────────────

function CreateCampaignModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [dailyLimit, setDailyLimit] = useState(50);
  const [windowStart, setWindowStart] = useState('09:00');
  const [windowEnd, setWindowEnd] = useState('17:00');
  const [timezone, setTimezone] = useState('UTC');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const campaign = await campaignsApi.create({
        name,
        daily_limit: dailyLimit,
        send_window_start: windowStart,
        send_window_end: windowEnd,
        timezone,
      });
      onCreated(campaign.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create campaign');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="New Campaign" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Campaign Name" required>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Q2 SaaS Outreach"
            required
          />
        </Field>

        <Field label="Daily Send Limit" required hint="Max emails sent per day across this campaign">
          <Input
            type="number"
            min={1}
            max={500}
            value={dailyLimit}
            onChange={(e) => setDailyLimit(Number(e.target.value))}
            required
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Send Window Start" required hint="24h format, e.g. 09:00">
            <Input
              value={windowStart}
              onChange={(e) => setWindowStart(e.target.value)}
              placeholder="09:00"
              pattern="\d{2}:\d{2}"
              required
            />
          </Field>
          <Field label="Send Window End" required hint="24h format, e.g. 17:00">
            <Input
              value={windowEnd}
              onChange={(e) => setWindowEnd(e.target.value)}
              placeholder="17:00"
              pattern="\d{2}:\d{2}"
              required
            />
          </Field>
        </div>

        <Field label="Timezone">
          <Select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            <option value="UTC">UTC</option>
            <option value="America/New_York">America/New_York (ET)</option>
            <option value="America/Chicago">America/Chicago (CT)</option>
            <option value="America/Denver">America/Denver (MT)</option>
            <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
            <option value="Europe/London">Europe/London</option>
            <option value="Europe/Paris">Europe/Paris</option>
            <option value="Europe/Berlin">Europe/Berlin</option>
            <option value="Asia/Jerusalem">Asia/Jerusalem</option>
            <option value="Asia/Tokyo">Asia/Tokyo</option>
            <option value="Australia/Sydney">Australia/Sydney</option>
          </Select>
        </Field>

        {error && (
          <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>
        )}

        <SubmitButton loading={loading}>Create Campaign</SubmitButton>

        <p className="text-xs text-gray-600 text-center">
          You'll be taken to the campaign page to add email steps and attach leads.
        </p>
      </form>
    </Modal>
  );
}

// ─── Card View ────────────────────────────────────────────────────────────────

function CampaignCard({ c, onClick }: { c: CampaignMetric; onClick: () => void }) {
  return (
    <div
      onClick={onClick}
      className="bg-gray-900 border border-gray-800 rounded-xl p-5 cursor-pointer hover:border-indigo-500/50 hover:bg-gray-800/60 transition-all"
    >
      <div className="flex items-start justify-between mb-3">
        <div>
          <p className="font-semibold text-gray-100 truncate max-w-[180px]">{c.campaign_name}</p>
        </div>
        <CampaignStatusBadge status={c.campaign_status} />
      </div>
      <div className="grid grid-cols-2 gap-3 mt-4">
        <Stat label="Leads" value={c.leads_total} />
        <Stat label="Sent" value={c.emails_sent} />
        <Stat
          label="Reply Rate"
          value={pct(c.reply_rate)}
          highlight={c.reply_rate > 0.1 ? 'green' : undefined}
        />
        <Stat
          label="Interested"
          value={c.interested}
          highlight={c.interested > 0 ? 'green' : undefined}
        />
        <Stat
          label="Meetings"
          value={c.meetings_scheduled}
          highlight={c.meetings_scheduled > 0 ? 'green' : undefined}
        />
        <Stat
          label="Failed"
          value={c.failed_drafts}
          highlight={c.failed_drafts > 0 ? 'red' : undefined}
        />
      </div>
      <div className="mt-4 pt-3 border-t border-gray-800 flex justify-end">
        <span className="text-xs text-indigo-400 flex items-center gap-1">View details <ChevronRight size={12} /></span>
      </div>
    </div>
  );
}

function Stat({ label, value, highlight }: { label: string; value: string | number; highlight?: 'green' | 'red' }) {
  return (
    <div>
      <p className="text-xs text-gray-500">{label}</p>
      <p className={`text-sm font-semibold mt-0.5 ${
        highlight === 'green' ? 'text-emerald-400' :
        highlight === 'red' ? 'text-red-400' :
        'text-gray-300'
      }`}>{value}</p>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function Campaigns() {
  const [rows, setRows] = useState<CampaignMetric[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [viewMode, setViewMode] = useState<'table' | 'card'>('card');
  const navigate = useNavigate();

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setRows(await dashboard.campaigns()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Failed to load campaigns'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  function handleCreated(id: string) {
    setShowCreate(false);
    navigate(`/campaigns/${id}`);
  }

  if (loading) return <LoadingState label="Loading campaigns…" />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <>
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <p className="text-sm text-gray-500">{rows.length} campaign{rows.length !== 1 ? 's' : ''}</p>
          <div className="flex items-center gap-2">
            {/* View toggle */}
            <div className="flex items-center bg-gray-900 border border-gray-800 rounded-lg p-0.5">
              <button
                onClick={() => setViewMode('table')}
                className={`p-1.5 rounded-md transition-colors ${viewMode === 'table' ? 'bg-indigo-600/30 text-indigo-400' : 'text-gray-500 hover:text-gray-300'}`}
                title="Table view"
              >
                <List size={14} />
              </button>
              <button
                onClick={() => setViewMode('card')}
                className={`p-1.5 rounded-md transition-colors ${viewMode === 'card' ? 'bg-indigo-600/30 text-indigo-400' : 'text-gray-500 hover:text-gray-300'}`}
                title="Card view"
              >
                <LayoutGrid size={14} />
              </button>
            </div>
            <button onClick={load} className="p-2 text-gray-400 hover:text-gray-200 hover:bg-gray-800 rounded-lg transition-colors">
              <RefreshCw size={14} />
            </button>
            <button
              onClick={() => setShowCreate(true)}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
            >
              <Plus size={15} />
              New Campaign
            </button>
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-10 text-center">
            <p className="text-gray-500 mb-1">No campaigns yet</p>
            <p className="text-sm text-gray-600 mb-4">
              Create a campaign, add email steps (templates), then attach leads.
            </p>
            <button
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
            >
              <Plus size={15} />
              Create your first campaign
            </button>
          </div>
        ) : viewMode === 'card' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {rows.map((c) => (
              <CampaignCard
                key={c.campaign_id}
                c={c}
                onClick={() => navigate(`/campaigns/${c.campaign_id}`)}
              />
            ))}
          </div>
        ) : (
          <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-800">
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Campaign</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Leads</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Sent</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Reply Rate</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Interested</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Meetings</th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">Failed</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr
                    key={c.campaign_id}
                    onClick={() => navigate(`/campaigns/${c.campaign_id}`)}
                    className="border-b border-gray-800/50 hover:bg-gray-800/40 transition-colors cursor-pointer"
                  >
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-200 truncate max-w-[220px]">{c.campaign_name}</p>
                    </td>
                    <td className="px-4 py-3"><CampaignStatusBadge status={c.campaign_status} /></td>
                    <td className="px-4 py-3 text-right text-gray-300">{c.leads_total}</td>
                    <td className="px-4 py-3 text-right text-gray-300">{c.emails_sent}</td>
                    <td className="px-4 py-3 text-right">
                      <span className={c.reply_rate > 0.1 ? 'text-emerald-400' : 'text-gray-400'}>
                        {pct(c.reply_rate)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className={c.interested > 0 ? 'text-emerald-400 font-medium' : 'text-gray-500'}>{c.interested}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className={c.meetings_scheduled > 0 ? 'text-emerald-400 font-medium' : 'text-gray-500'}>{c.meetings_scheduled}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className={c.failed_drafts > 0 ? 'text-red-400' : 'text-gray-600'}>{c.failed_drafts}</span>
                    </td>
                    <td className="px-4 py-3 text-right text-gray-600">
                      <ChevronRight size={14} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate && (
        <CreateCampaignModal onClose={() => setShowCreate(false)} onCreated={handleCreated} />
      )}
    </>
  );
}
